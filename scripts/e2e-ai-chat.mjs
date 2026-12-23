// The AI chat panel (src/app/methods/ai-chat-methods.js) in the real app,
// with the provider answered by the test (Playwright routes: nothing leaves):
//
//   - the top bar's AI button opens a chooser (ai-menu-methods.js): Chat here
//     and Connect your AI app, each with its state, by keyboard too, and ☰
//     has them under an AI heading; on the web the connection says it is the
//     desktop's; on the desktop it opens its settings;
//   - Chat here opens the panel on its setup view, which says what leaves and
//     where before anything is sent; Start without a key asks for one;
//   - with a key, a message runs a turn: the model's get_state and add_signal
//     run through the same commands as MCP (the signal is plotted), each call
//     is listed with what was sent and returned, the reply is shown with its
//     tokens and estimated cost, and the conversation's total;
//   - the request carries the key in Anthropic's header, the browser-access
//     header, every command as a tool, the cache setting, and the tool results;
//   - a command that asks first (close_file) asks in the app's dialog, naming
//     the assistant; No reaches the model as the user's no;
//   - Stop ends a turn that is waiting for the provider; a busy one (503) is
//     asked again after a wait, said in the panel, and Try again sends the
//     same request once more; a refused key is said in words; New conversation starts again;
//   - the key is forgotten with the page unless "remember" is ticked;
//   - the calls are in the activity log (📋);
//   - on the desktop (omvDesktop stubbed), the key goes to the main process
//     and the page's requests carry none;
//   - a local model (stage 4): the panel says nothing leaves the computer,
//     asks for the server's address (only one on this computer) and no key,
//     offers a few tools, shows no cost, and says when the server is not
//     there; on the desktop the address goes to the main process.
//   - "Other" at another address: asked first, and Cancel keeps the
//     conversation, its address and its key; on yes, nothing of the old
//     conversation goes to the new service; prices are per address; a reply
//     without usage says so and estimates no cost;
//   - the model is one list (suggested, then every model on request) whose
//     "Other" opens a field for a name; on a phone the panel takes the
//     screen, nothing cut at its edge, its fields at 16 px;
//   - the conversation (a question, an answer) is selectable to copy; the
//     rest of the app, the panel's header included, is not.
//
// Needs a Chromium for Playwright. Run with `npm run e2e:ai-chat`.
import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import './support/e2e-navigation-log.mjs';
import { createServer } from 'vite';
import { COMMANDS } from '../src/ai/command-catalog.js';

const ROWS = 2000;
const lines = ['t,wave,line'];
for (let i = 0; i < ROWS; i++) lines.push([(i * 0.01).toFixed(2), Math.sin(i / 20).toFixed(6), (i / 10).toFixed(3)].join(','));
const file = { name: 'chat.csv', mimeType: 'text/csv', buffer: Buffer.from(`${lines.join('\n')}\n`) };
const KEY = 'sk-ant-test-0123456789';
const OTHER = 'Other: type its name…';

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const browser = await chromium.launch();

const toolUse = (id, name, input) => ({
    id: `msg_${id}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id, name, input }],
    usage: { input_tokens: 120, cache_creation_input_tokens: 9000, cache_read_input_tokens: 0, output_tokens: 40 },
});
const textReply = text => ({
    id: 'msg_text', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn',
    content: [{ type: 'text', text }],
    usage: { input_tokens: 80, cache_creation_input_tokens: 0, cache_read_input_tokens: 9500, output_tokens: 25 },
});

async function openApp({ desktop = false, device = null } = {}) {
    const context = await browser.newContext(device || { viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (desktop) {
        await page.addInitScript(() => {
            const sent = [];
            const keys = { anthropic: null, openai: null, google: null };
            window.__chatSent = sent;
            window.__chatKeys = [];
            window.omvDesktop = {
                ai: {
                    getStatus: async () => ({ enabled: false, running: false }),
                    setEnabled: async () => ({ enabled: false, running: false }),
                    ready() {},
                    reply() {},
                    onCall: () => () => {},
                    onCancel: () => () => {},
                    onStatus: () => () => {},
                    chat: {
                        keys: async () => ({ keys: { ...keys }, canRemember: true }),
                        setKey: async (provider, key, remember) => {
                            window.__chatKeys.push({ provider, key, remember });
                            keys[provider] = remember ? 'saved' : 'session';
                            return { ok: true, keys: { ...keys }, canRemember: true };
                        },
                        forgetKey: async (provider) => { keys[provider] = null; return { ok: true }; },
                        request: async (id, provider, request, base) => {
                            sent.push({ id, provider, request, base });
                            const body = provider === 'local'
                                ? { model: 'llama3.2', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello from the local model.' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }
                                : { id: 'm', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
                                    content: [{ type: 'text', text: 'Hello from the desktop.' }], usage: { input_tokens: 10, output_tokens: 5 } };
                            return { status: 200, text: JSON.stringify(body) };
                        },
                        abort() {},
                    },
                },
            };
        });
    }
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 60000 });
    return { page, context, errors };
}

const lastText = page => page.evaluate(() => [...document.querySelectorAll('.ai-chat-log .ai-chat-msg')].map(node => node.textContent));

async function sendMessage(page, text) {
    await page.fill('.ai-chat-input', text);
    await page.press('.ai-chat-input', 'Enter');
}

async function waitIdle(page) {
    await page.waitForFunction(() => !document.querySelector('.ai-chat-send')?.hidden, null, { timeout: 30000 });
}

// ─── Web ────────────────────────────────────────────────────────────────────
{
    const { page, context, errors } = await openApp();
    const requests = [];
    let mode = 'turn';
    let release = null;
    await page.route('https://api.anthropic.com/**', async (route) => {
        const request = route.request();
        const body = request.postDataJSON?.() || null;
        requests.push({ url: request.url(), headers: request.headers(), body });
        if (request.method() === 'GET') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 'claude-haiku-5-5' }, { id: 'claude-sonnet-5-5' }] }) });
        }
        if (mode === 'hang') {
            await new Promise((resolve) => { release = resolve; });
            return route.abort().catch(() => {});
        }
        if (mode === 'busy' || mode === 'busy-always') {
            if (mode === 'busy') mode = 'turn-text';
            return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }) });
        }
        if (mode === 'turn-text') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(textReply('Answered after a busy moment.')) });
        }
        if (mode === 'badkey') {
            return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
        }
        const messages = body.messages;
        const last = messages.at(-1);
        let reply;
        if (mode === 'close') {
            reply = last.content[0]?.type === 'tool_result' ? textReply('You said no; the file stays open.') : toolUse('toolu_close', 'close_file', { file: 'f1' });
        } else if (messages.length === 1) {
            reply = toolUse('toolu_1', 'get_state', {});
        } else if (messages.length === 3) {
            reply = toolUse('toolu_2', 'add_signal', { plot: 'active', signals: [{ name: 'wave' }] });
        } else {
            reply = textReply('Done: **wave** is plotted.');
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(reply) });
    });

    // ✦ ▸ Chat here
    await page.click('#ai-chat-btn');
    await page.locator('#ai-menu [data-ai-action="chat"]').click();
    await page.waitForSelector('#ai-chat:not([hidden]) .ai-chat-setup:not([hidden])');
    const privacy = await page.textContent('.ai-chat-privacy');
    assert.match(privacy, /go to the provider you choose/);
    assert.match(privacy, /Nothing is sent until you press Send/);
    assert.equal(await page.inputValue('#ai-chat-provider'), 'anthropic');
    assert.equal(await page.inputValue('#ai-chat-model-input'), 'claude-haiku-5-5', 'the cheapest model by default');
    // One list for the model, no second field beside it.
    assert.equal(await page.inputValue('#ai-chat-model-pick'), 'claude-haiku-5-5');
    assert.equal(await page.isVisible('#ai-chat-model-input'), false, 'the field only for a model the list does not have');
    assert.match(await page.textContent('.ai-chat-prices'), /0\.1 input, 0\.5 output/);
    assert.equal(await page.inputValue('#ai-chat-effort'), 'low', 'thinking little by default');
    assert.equal(await page.isVisible('.ai-chat-free-note'), false, 'no free tier said for Claude');
    // Gemini: its cheapest model, and its free tier said with what it implies.
    await page.selectOption('#ai-chat-provider', 'google');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'gemini-3.5-flash-lite');
    assert.equal(await page.isVisible('.ai-chat-free-note'), true);
    assert.match(await page.textContent('.ai-chat-free-note'), /Google AI Studio works without a card.*improve its products/);
    await page.selectOption('#ai-chat-provider', 'anthropic');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'claude-haiku-5-5');
    assert.deepEqual(await page.$$eval('.ai-chat-model-pick option', options => options.map(o => o.value)).then(values => values.slice(0, 2)), ['claude-haiku-5-5', 'claude-sonnet-5-5'], 'the cheapest first');
    assert.equal(await page.$eval('.ai-chat-model-pick', select => select.options[select.options.length - 1].textContent), OTHER, 'Other last');
    assert.equal(requests.length, 0, 'nothing sent before Send');

    // Start without a key: asked for one.
    await page.click('.ai-chat-start');
    await page.waitForFunction(() => /API key/.test(document.querySelector('.ai-chat-setup-error')?.textContent || ''));
    await page.fill('#ai-chat-key', KEY);
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv-ai-chat-key-anthropic')), null, 'not remembered unless asked');
    assert.equal(requests.length, 0, 'nothing sent before Send');

    // A turn: get_state, add_signal, text.
    await sendMessage(page, 'Plot the wave');
    await page.waitForFunction(() => /wave is plotted/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 30000 });
    await waitIdle(page);
    const plotted = await page.evaluate(() => window.app._aiRunner().call('get_state', { detail: 'full' }, { client: 'e2e', connection: 'check' }));
    assert.match(JSON.stringify(plotted), /"wave"/, 'the signal is plotted');
    // The conversation is text to copy: a drag over a message selects it, the
    // question asked as the answer; nothing else of the app is selectable.
    for (const kind of ['user', 'assistant']) {
        const box = await page.locator(`.ai-chat-log .ai-chat-msg.ai-chat-${kind}`).first().boundingBox();
        assert.ok(box, `a ${kind} message is shown`);
        await page.evaluate(() => window.getSelection().removeAllRanges());
        await page.mouse.move(box.x + 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
        await page.mouse.up();
        const selected = await page.evaluate(() => window.getSelection().toString());
        assert.ok(selected.trim().length > 3, `the ${kind}'s message is selected by a drag: "${selected}"`);
    }
    const selectable = await page.evaluate(() => ({
        header: getComputedStyle(document.querySelector('.ai-chat-header')).userSelect,
        body: getComputedStyle(document.body).userSelect,
    }));
    assert.deepEqual(selectable, { header: 'none', body: 'none' }, 'only the conversation');
    await page.evaluate(() => window.getSelection().removeAllRanges());
    const toolLines = await page.$$eval('.ai-chat-tool summary', nodes => nodes.map(node => node.textContent));
    assert.equal(toolLines.length, 2);
    assert.match(toolLines[0], /get_state · done/);
    assert.match(toolLines[1], /add_signal · done/);
    const meta = await page.$$eval('.ai-chat-meta', nodes => nodes.map(node => node.textContent));
    assert.equal(meta.length, 3);
    // 120 + 9000 cache write in, 40 out, at $0.10 / $0.125 (write) / $0.50 per million.
    assert.match(meta[0], /9,120 tokens in · 40 out · ≈ US\$0\.0012/);
    assert.match(meta[2], /9,580 tokens in \(9,500 from the cache\) · 25 out/);
    assert.match(await page.textContent('.ai-chat-total'), /This conversation: .* tokens · ≈ US\$/);
    assert.match(await page.getAttribute('.ai-chat-input', 'placeholder'), /Shift\+Enter/, 'the keys named where there is a keyboard');
    assert.equal(await page.isVisible('#ai-chat-free-tier'), false, 'no free tier for Claude');
    assert.equal(await page.$eval('.ai-chat-assistant strong', node => node.textContent), 'wave');

    // What went out.
    const posts = requests.filter(entry => entry.body);
    assert.equal(posts.length, 3);
    assert.equal(posts[0].headers['x-api-key'], KEY);
    assert.equal(posts[0].headers['anthropic-dangerous-direct-browser-access'], 'true');
    // At the privacy level "results" (the default), the tools that need
    // "python" are not offered, and the instructions say so.
    const offeredNames = posts[0].body.tools.map(tool => tool.name);
    assert.equal(offeredNames.length, COMMANDS.length - 3);
    for (const name of ['run_python', 'capture_plot', 'python_panel']) assert.equal(offeredNames.includes(name), false, name);
    const instructions = posts[0].body.system.map(block => block.text).join('\n');
    assert.match(instructions, /privacy level the user chose in the app \("results"\), these tools are not offered: capture_plot\. .*settings \(⚙\), "What the AI app can see"\./);
    // Python: that it is there, what for, and how the user lets it run, in the app's own words.
    assert.match(instructions, /The app has Python .* for what its own tools cannot do, but the privacy level the user chose does not let you run it\..*tell the user they can allow it in this panel's settings \(⚙\), "What the AI app can see": "Python and pictures too: /);
    assert.deepEqual(posts[0].body.cache_control, { type: 'ephemeral' });
    assert.equal(posts[0].body.model, 'claude-haiku-5-5');
    assert.deepEqual(posts[0].body.output_config, { effort: 'low' }, 'low effort sent');
    const result = posts[1].body.messages[2].content[0];
    assert.equal(result.type, 'tool_result');
    assert.equal(result.tool_use_id, 'toolu_1');
    assert.match(result.content[0].text, /"files"/);

    // A command that asks first: No reaches the model.
    mode = 'close';
    await sendMessage(page, 'Close the file');
    await page.waitForSelector('.modal-dialog-ai', { timeout: 20000 });
    const requester = await page.evaluate(() => document.querySelector('.modal-dialog-ai')?.textContent || '');
    assert.match(requester, /Assistant \(Anthropic \(Claude\)\)/);
    await page.click('.modal-dialog-ai .modal-btn-cancel');
    await page.waitForFunction(() => /file stays open/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 30000 });
    await waitIdle(page);
    assert.equal(await page.evaluate(() => window.app.plotManager.files.size), 1);
    const declined = requests.filter(entry => entry.body).at(-1).body.messages.at(-1).content[0];
    assert.equal(declined.is_error, true);
    assert.match(declined.content[0].text, /declin|refus|no/i);

    // The activity log has the calls, under the assistant's name.
    const log = await page.evaluate(() => window.app._aiLog.map(entry => `${entry.client}:${entry.command}`));
    assert.ok(log.includes('Assistant (Anthropic (Claude)):add_signal'), log.join(', '));
    await page.click('.ai-chat-btn-log');
    await page.waitForSelector('.ai-log-dialog #ai-activity-log li');
    assert.match(await page.textContent('.ai-log-dialog #ai-activity-log'), /add_signal/);
    await page.click('.ai-log-dialog .modal-btn-confirm');

    // Stop while the provider has not answered.
    mode = 'hang';
    await sendMessage(page, 'Something slow');
    await page.waitForSelector('.ai-chat-stop:not([hidden])');
    await page.click('.ai-chat-stop');
    await page.waitForFunction(() => /Stopped\./.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 10000 });
    release?.();
    await waitIdle(page);

    // A daily allowance used up (Gemini's free tier): said as such, with when
    // it comes back and that another model has its own, not "wait a moment".
    const daily = await page.evaluate(() => window.app._aiChatErrorText('google', {
        code: 'rate_limited',
        message: 'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 500. Generate content requests per day limit exceeded on Free Tier. Please retry in 12h1m55.9s.',
    }));
    assert.match(daily, /used up today's free requests for this model: it answers again in about 12 h\. .*another one in ⚙/, daily);
    const minute = await page.evaluate(() => window.app._aiChatErrorText('google', { code: 'rate_limited', message: 'Resource exhausted. Please retry in 30s.' }));
    assert.match(minute, /too many requests: wait a moment/, minute);

    // A busy provider (503, "high demand" on a free key): asked again after a
    // wait, said while it waits, and the turn goes on.
    await page.evaluate(() => { window.app._aiChatRetryDelays = [1500, 50]; });
    mode = 'busy';
    await sendMessage(page, 'Are you there?');
    await page.waitForFunction(() => /is busy: asking again in 2 s \(1 of 2\)/.test(document.querySelector('.ai-chat-status')?.textContent || ''), null, { timeout: 10000 });
    await page.waitForFunction(() => /Answered after a busy moment/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 20000 });
    await waitIdle(page);
    // Busy every time: the error, and Try again sends the same request.
    mode = 'busy-always';
    const before = requests.filter(entry => entry.body).length;
    await sendMessage(page, 'Still there?');
    await page.waitForSelector('.ai-chat-log .ai-chat-try-again', { timeout: 20000 });
    await waitIdle(page);
    assert.equal(requests.filter(entry => entry.body).length - before, 3, 'asked, then asked again twice');
    const lastSent = requests.filter(entry => entry.body).at(-1).body.messages;
    mode = 'turn-text';
    const userLines = await page.$$eval('.ai-chat-log .ai-chat-user', nodes => nodes.length);
    await page.click('.ai-chat-log .ai-chat-try-again');
    await page.waitForFunction(() => document.querySelectorAll('.ai-chat-log .ai-chat-assistant').length >= 1 && /Answered after a busy moment[\s\S]*Answered after a busy moment/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 20000 });
    await waitIdle(page);
    assert.equal(await page.$$eval('.ai-chat-log .ai-chat-user', nodes => nodes.length), userLines, 'nothing retyped');
    assert.deepEqual(requests.filter(entry => entry.body).at(-1).body.messages, lastSent, 'the same request again');
    assert.equal(await page.$$eval('.ai-chat-log .ai-chat-try-again', nodes => nodes.length), 0, 'no stale Try again after it worked');
    assert.doesNotMatch(await page.textContent('.ai-chat-log'), /is busy/i, 'the error the retry answered is gone');
    await page.evaluate(() => { window.app._aiChatRetryDelays = null; });

    // A refused key, in words.
    mode = 'badkey';
    const errorsBefore = await page.$$eval('.ai-chat-log .ai-chat-error', nodes => nodes.length);
    await sendMessage(page, 'Hello');
    await page.waitForFunction(n => document.querySelectorAll('.ai-chat-log .ai-chat-error').length > n, errorsBefore);
    const refused = await page.$$eval('.ai-chat-log .ai-chat-error', nodes => nodes.at(-1).textContent);
    assert.match(refused, /refused the key: check it in Settings/);
    assert.doesNotMatch(refused, /Try again/, 'a refused key is not tried again');
    await waitIdle(page);

    // New conversation: asked first, then empty again.
    await page.click('.ai-chat-btn-new');
    await page.waitForSelector('.modal-overlay.show');
    await page.click('.modal-overlay.show .modal-btn-confirm');
    await page.waitForFunction(() => /Ask about the open files/.test(document.querySelector('.ai-chat-log')?.textContent || ''));
    assert.match(await page.textContent('.ai-chat-log'), /Ask about the open files/);
    assert.equal(await page.textContent('.ai-chat-total'), '');

    // Settings: list the models; remember the key in this browser.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.waitForFunction(() => /until this page closes/.test(document.querySelector('.ai-chat-key-state')?.textContent || ''));
    await page.click('.ai-chat-list-models');
    await page.waitForFunction(() => /2 models/.test(document.querySelector('.ai-chat-models-line')?.textContent || ''));
    // The listed models in the one list; Other opens the field for a name.
    assert.deepEqual(await page.$$eval('.ai-chat-model-pick option', options => options.map(o => o.textContent)), ['claude-haiku-5-5', 'claude-sonnet-5-5', OTHER]);
    assert.equal(await page.inputValue('.ai-chat-model-pick'), await page.inputValue('#ai-chat-model-input'), 'on the model in use');
    await page.selectOption('.ai-chat-model-pick', 'claude-sonnet-5-5');
    assert.equal(await page.inputValue('#ai-chat-model-input'), 'claude-sonnet-5-5');
    await page.selectOption('.ai-chat-model-pick', { label: OTHER });
    assert.equal(await page.isVisible('#ai-chat-model-input'), true, 'Other: the field opens');
    await page.fill('#ai-chat-model-input', 'my-own-model');
    assert.equal(await page.inputValue('.ai-chat-model-pick') !== 'claude-sonnet-5-5', true, 'a model typed by hand: Other stays');
    await page.selectOption('.ai-chat-model-pick', 'claude-haiku-5-5');
    assert.equal(await page.isVisible('#ai-chat-model-input'), false, 'a listed model: the field closes');
    await page.fill('#ai-chat-key', KEY);
    await page.check('#ai-chat-remember');
    await page.click('.ai-chat-start');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv-ai-chat-key-anthropic')), KEY);
    await page.click('.ai-chat-btn-settings');
    await page.waitForFunction(() => /saved in this browser/.test(document.querySelector('.ai-chat-key-state')?.textContent || ''));
    await page.click('.ai-chat-forget');
    await page.waitForFunction(() => /No key yet/.test(document.querySelector('.ai-chat-key-state')?.textContent || ''));
    assert.equal(await page.evaluate(() => localStorage.getItem('omv-ai-chat-key-anthropic')), null);

    // Another provider: no built-in prices, the user's own are kept.
    await page.selectOption('#ai-chat-provider', 'openai');
    await page.selectOption('.ai-chat-model-pick', { label: OTHER });
    await page.fill('#ai-chat-model-input', 'gpt-test');
    await page.dispatchEvent('#ai-chat-model-input', 'input');
    assert.match(await page.textContent('.ai-chat-prices'), /Your price for gpt-test/);

    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - web: setup, a turn through the commands, cost, confirmation, Stop, errors, keys');
}

// ─── A local model (web) ────────────────────────────────────────────────────
{
    const { page, context, errors } = await openApp();
    const requests = [];
    let down = false;
    let localPosts = 0;
    await page.route('http://127.0.0.1:11434/**', async (route) => {
        const request = route.request();
        const body = request.postDataJSON?.() || null;
        requests.push({ url: request.url(), headers: request.headers(), body });
        if (down) return route.abort('connectionrefused');
        if (request.method() === 'GET') {
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ object: 'list', data: [{ id: 'llama3.2' }, { id: 'qwen3:8b' }] }) });
        }
        const messages = body.messages;
        // Ollama's default context (4096 tokens): it reads what fits, far less
        // than sent once every tool is offered.
        const read = tokens => (body.tools.length > 10 ? 1500 : tokens);
        let reply;
        localPosts += 1;
        if (localPosts === 1) {
            // The first reply streams, as Ollama sends it: thoughts, text, a call.
            const add = JSON.stringify({ plot: 'active', signals: [{ name: 'line' }] });
            const chunks = [
                { model: 'qwen3:8b', choices: [{ index: 0, delta: { role: 'assistant', reasoning: 'The user wants the line.' } }] },
                { model: 'qwen3:8b', choices: [{ index: 0, delta: { content: 'Adding ' } }] },
                { model: 'qwen3:8b', choices: [{ index: 0, delta: { content: 'it.' } }] },
                { model: 'qwen3:8b', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'add_signal', arguments: add } }] } }] },
                { model: 'qwen3:8b', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
                { model: 'qwen3:8b', choices: [], usage: { prompt_tokens: 3000, completion_tokens: 20 } },
            ];
            const stream = `${chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`;
            return route.fulfill({ status: 200, contentType: 'text/event-stream', headers: { 'access-control-allow-origin': '*' }, body: stream });
        }
        if (messages.at(-1).role === 'user') {
            reply = { model: 'qwen3:8b', choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'add_signal', arguments: JSON.stringify({ plot: 'active', signals: [{ name: 'line' }] }) } }] } }], usage: { prompt_tokens: read(3500), completion_tokens: 20 } };
        } else {
            reply = { model: 'qwen3:8b', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Plotted **line**.' } }], usage: { prompt_tokens: read(3600), completion_tokens: 6 } };
        }
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(reply) });
    });
    await page.route('https://**', route => { requests.push({ url: route.request().url(), outside: true }); return route.abort(); });

    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat .ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'local');
    await page.waitForFunction(() => /nothing leaves this computer/.test(document.querySelector('.ai-chat-privacy')?.textContent || ''));
    assert.equal(await page.isVisible('#ai-chat-key'), false, 'no key for a local model');
    assert.equal(await page.isVisible('.ai-chat-prices'), false, 'no prices');
    assert.equal(await page.inputValue('#ai-chat-local-url'), 'http://127.0.0.1:11434');
    assert.equal(await page.inputValue('#ai-chat-tools'), 'few');
    // Nothing to pick from before the server is asked: the field alone.
    assert.equal(await page.isVisible('.ai-chat-model-pick'), false);
    assert.equal(await page.isVisible('#ai-chat-model-input'), true);
    assert.match(await page.textContent('.ai-chat-list-models'), /List the models on this server/);
    assert.doesNotMatch(await page.textContent('.ai-chat-local-note'), /OLLAMA_ORIGINS/, 'a page on this computer needs no OLLAMA_ORIGINS');

    // Only an address on this computer.
    await page.fill('#ai-chat-local-url', 'http://192.168.1.20:11434');
    await page.click('.ai-chat-start');
    await page.waitForFunction(() => /server on this computer/.test(document.querySelector('.ai-chat-setup-error')?.textContent || ''));
    assert.equal(requests.length, 0);

    await page.fill('#ai-chat-local-url', 'http://127.0.0.1:11434/v1');
    await page.click('.ai-chat-list-models');
    await page.waitForFunction(() => /2 models/.test(document.querySelector('.ai-chat-models-line')?.textContent || ''));
    assert.equal(await page.inputValue('#ai-chat-model-input'), 'llama3.2', 'no model yet: the first the server has');
    await page.selectOption('.ai-chat-model-pick', 'qwen3:8b');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.match(await page.textContent('.ai-chat-model'), /Local model.*qwen3:8b/);

    await sendMessage(page, 'Plot the line');
    await page.waitForFunction(() => /Plotted line\./.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 30000 });
    await waitIdle(page);
    const plotted = await page.evaluate(() => window.app._aiRunner().call('get_state', { detail: 'full' }, { client: 'e2e', connection: 'check' }));
    assert.match(JSON.stringify(plotted), /"line"/, 'the signal is plotted');
    const posts = requests.filter(entry => entry.body);
    assert.equal(posts.length, 2);
    assert.equal(posts[0].url, 'http://127.0.0.1:11434/v1/chat/completions');
    // run_python needs the privacy level "python": not offered at "results".
    assert.deepEqual(posts[0].body.tools.map(tool => tool.function.name), ['get_state', 'add_signal', 'set_analysis', 'get_analysis_result']);
    assert.equal(posts[0].headers.authorization, undefined, 'no key');
    assert.equal(posts[1].body.messages.at(-1).role, 'tool');
    const meta = await page.$$eval('.ai-chat-meta', nodes => nodes.map(node => node.textContent));
    assert.match(meta[0], /3,000 tokens in · 20 out$/, 'no cost');
    assert.equal(posts[0].body.stream, true, 'streamed');
    assert.match(await page.textContent('.ai-chat-log'), /Adding it\./, 'the streamed reply, put together');
    assert.equal(await page.$$eval('.ai-chat-live, .ai-chat-status', nodes => nodes.length), 0, 'nothing left of it while it came');
    assert.ok(JSON.stringify(posts[0].body.tools).length < 10000, 'a few tools, short');
    assert.equal(await page.$$eval('.ai-chat-context-cut', nodes => nodes.length), 0, 'the model read it all');
    assert.match(await page.textContent('.ai-chat-total'), /tokens$/);
    assert.ok(!requests.some(entry => entry.outside), 'nothing went outside');

    // ⚙ and back: the conversation stays.
    const before = await page.textContent('.ai-chat-log');
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    assert.equal(await page.isVisible('.ai-chat-back'), true, 'a way back to the chat');
    await page.click('.ai-chat-back');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.equal(await page.textContent('.ai-chat-log'), before, 'Back: the conversation as it was');
    // Another set of tools: the conversation stays, and goes on with them.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#ai-chat-tools')?.value === 'few');
    await page.selectOption('#ai-chat-tools', 'all');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.equal(await page.textContent('.ai-chat-log'), before, 'another set of tools: the conversation stays');
    const sentBefore = requests.filter(entry => entry.body).length;
    await sendMessage(page, 'And again');
    await page.waitForFunction(() => document.querySelectorAll('.ai-chat-log .ai-chat-tool').length === 2, null, { timeout: 30000 });
    await waitIdle(page);
    const next = requests.filter(entry => entry.body)[sentBefore];
    assert.equal(next.body.tools.length, COMMANDS.length - 3, 'every tool the privacy level allows, from then on');
    assert.ok(next.body.messages.some(message => message.role === 'tool'), 'with the history of the conversation');
    // Every tool is far more than a 4096-token context: said, once.
    assert.equal(await page.$$eval('.ai-chat-context-cut', nodes => nodes.length), 1, 'a context too small is said once');
    assert.match(await page.textContent('.ai-chat-context-cut'), /read only 1,500 of about [\d,]+ tokens.*OLLAMA_CONTEXT_LENGTH=16384/);
    // ＋ asks first: No keeps the conversation.
    await page.click('.ai-chat-btn-new');
    await page.waitForSelector('.modal-overlay.show');
    assert.match(await page.textContent('.modal-overlay.show'), /Start a new conversation/);
    await page.click('.modal-overlay.show .modal-btn-cancel');
    assert.match(await page.textContent('.ai-chat-log'), /And again/, '＋ then No: the conversation stays');
    // Another provider asks first too: No keeps it.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'anthropic');
    await page.fill('#ai-chat-key', KEY);
    await page.click('.ai-chat-start');
    await page.waitForSelector('.modal-overlay.show');
    assert.match(await page.textContent('.modal-overlay.show'), /Change the provider/);
    await page.click('.modal-overlay.show .modal-btn-cancel');
    await page.waitForSelector('.modal-overlay.show', { state: 'detached' }).catch(() => {});
    await page.click('.ai-chat-back');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.match(await page.textContent('.ai-chat-log'), /And again/, 'another provider, then No: the conversation stays');
    assert.match(await page.textContent('.ai-chat-model'), /Local model.*qwen3:8b/, 'and its settings');

    // A reload of the page: the conversation comes back, said so, and goes on.
    await page.reload();
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 60000 });
    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    const restored = await page.textContent('.ai-chat-log');
    assert.match(restored, /Plot the line/, 'after a reload: the conversation is back');
    assert.match(restored, /And again/);
    assert.match(restored, /brought back after the page was reloaded/, 'said so');
    assert.match(await page.textContent('.ai-chat-total'), /tokens$/, 'with its total');
    const sentBeforeReload = requests.filter(entry => entry.body).length;
    await sendMessage(page, 'After the reload');
    await page.waitForFunction(() => /After the reload/.test(document.querySelector('.ai-chat-log')?.textContent || ''));
    await waitIdle(page);
    const afterReload = requests.filter(entry => entry.body)[sentBeforeReload];
    assert.ok(afterReload.body.messages.filter(message => message.role === 'user').length >= 3, 'the model gets the conversation from before');
    assert.equal(await page.$$eval('.ai-chat-context-cut', nodes => nodes.length), 1, 'still said once after the reload');
    await page.setInputFiles('#file-input', [file]);
    await page.waitForFunction(() => [...window.app.plotManager.files.values()][0]?.data, null, { timeout: 60000 });

    // The server is not running: said in words.
    down = true;
    await sendMessage(page, 'Again');
    await page.waitForSelector('.ai-chat-log .ai-chat-error');
    assert.match(await page.textContent('.ai-chat-log .ai-chat-error'), /http:\/\/127\.0\.0\.1:11434 did not answer.*Ollama or llama-server/);
    await waitIdle(page);

    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - local model (web): no key, an address on this computer, a few short tools, a streamed reply, a context too small said once, no cost, settings, Back, ＋ and another provider keep the conversation, a reload brings it back, server down');
}

// ─── OpenAI-compatible services (web) ───────────────────────────────────────
{
    const { page, context, errors } = await openApp();
    const requests = [];
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    const serve = async (route) => {
        const request = route.request();
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const body = request.postDataJSON?.() || null;
        requests.push({ url: request.url(), headers: request.headers(), body });
        if (request.method() === 'GET') {
            return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ object: 'list', data: [{ id: 'model-b' }, { id: 'model-a' }] }) });
        }
        const last = body.messages.at(-1);
        const offered = (body.tools || []).map(tool => tool.function?.name);
        const called = last.role === 'tool' ? body.messages.at(-2).tool_calls?.[0]?.function?.name : null;
        const call = (name, args) => ({ model: body.model, choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ id: `call_${body.messages.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 2900, completion_tokens: 20 } });
        // With the tools on demand, add_signal is loaded first.
        let reply;
        if (called === 'add_signal') reply = { model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Plotted **wave**.' } }], usage: { prompt_tokens: 3000, completion_tokens: 8 } };
        else if (offered.includes('add_signal')) reply = call('add_signal', { plot: 'active', signals: [{ name: 'wave' }] });
        else reply = call('load_tools', { names: ['add_signal'] });
        // A service that reports no usage.
        if (request.url().startsWith('https://gw.example.com/')) delete reply.usage;
        return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(reply) });
    };
    await page.route('https://api.mistral.ai/**', serve);
    await page.route('https://api.together.xyz/**', serve);
    await page.route('https://api.groq.com/**', serve);
    await page.route('https://gw.example.com/**', serve);
    await page.route('https://**', route => (/(api\.(mistral\.ai|together\.xyz|groq\.com)|gw\.example\.com)/.test(route.request().url()) ? route.fallback() : route.abort()));

    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat .ai-chat-setup:not([hidden])');
    const providers = await page.$$eval('#ai-chat-provider option', options => options.map(o => o.value));
    assert.deepEqual(providers, ['anthropic', 'openai', 'google', 'mistral', 'openrouter', 'groq', 'deepseek', 'xai', 'custom', 'local']);

    // Mistral: its name in what leaves, its key page, its price; no effort.
    await page.selectOption('#ai-chat-provider', 'mistral');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'mistral-small-latest');
    assert.match(await page.textContent('.ai-chat-privacy'), /go to Mistral, with your API key.*does not know this service's terms/);
    assert.equal(await page.getAttribute('.ai-chat-key-link', 'href'), 'https://console.mistral.ai/api-keys');
    assert.equal(await page.isVisible('#ai-chat-effort'), false, 'no effort setting');
    assert.match(await page.textContent('.ai-chat-prices'), /0\.15 input, 0\.6 output/);
    assert.equal(await page.isVisible('#ai-chat-custom-url'), false);
    assert.equal(await page.inputValue('#ai-chat-tools'), 'all');
    assert.equal(await page.isVisible('.ai-chat-free-note'), false);
    // Groq: its free key said, and a few tools to start with (a free key's
    // tokens a minute are fewer than every tool).
    await page.selectOption('#ai-chat-provider', 'groq');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'openai/gpt-oss-20b');
    assert.equal(await page.isVisible('.ai-chat-free-note'), true);
    assert.match(await page.textContent('.ai-chat-free-note'), /GroqCloud key works without a card/);
    assert.equal(await page.inputValue('#ai-chat-tools'), 'lazy', 'the tools on demand');
    assert.match(await page.textContent('.ai-chat-tools-note'), /loads those it needs/);
    // DeepSeek: where its servers are.
    await page.selectOption('#ai-chat-provider', 'deepseek');
    await page.waitForFunction(() => /servers in China/.test(document.querySelector('.ai-chat-privacy')?.textContent || ''));
    await page.selectOption('#ai-chat-provider', 'mistral');
    await page.waitForFunction(() => !/China/.test(document.querySelector('.ai-chat-privacy')?.textContent || ''));

    await page.fill('#ai-chat-key', 'mistral-key-0123');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    await sendMessage(page, 'Plot the wave');
    await page.waitForFunction(() => /Plotted wave\./.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 30000 });
    const posts = requests.filter(entry => entry.body);
    assert.equal(posts.length, 2);
    assert.equal(posts[0].url, 'https://api.mistral.ai/v1/chat/completions');
    assert.equal(posts[0].headers.authorization, 'Bearer mistral-key-0123');
    assert.equal(posts[0].body.model, 'mistral-small-latest');
    assert.equal(posts[0].body.stream, undefined, 'the whole reply at once');
    assert.ok(posts[0].body.tools.length > 10, 'every tool');
    // Lean: the shared types said once, in the instructions; no bounds.
    assert.match(posts[0].body.messages[0].content, /^PlotRef: a plot/m);
    assert.equal(JSON.stringify(posts[0].body.tools).includes('"pattern"'), false);
    assert.match(await page.textContent('.ai-chat-log'), /3,000|3000/);
    await waitIdle(page);

    // "Other": an https address, and its key only for it.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'custom');
    await page.waitForSelector('#ai-chat-custom-url', { state: 'visible' });
    assert.match(await page.textContent('.ai-chat-privacy'), /go to the service at the address below/);
    assert.equal(await page.isVisible('.ai-chat-key-link'), false, 'no key page');
    assert.equal(await page.isVisible('.ai-chat-model-pick'), false, 'no model known: the field alone');
    await page.fill('#ai-chat-custom-url', 'http://api.together.xyz/v1');
    await page.fill('#ai-chat-key', 'together-key-0123');
    await page.click('.ai-chat-list-models');
    await page.waitForFunction(() => /https address/.test(document.querySelector('.ai-chat-setup-error')?.textContent || ''));
    const before = requests.length;
    await page.fill('#ai-chat-custom-url', 'https://api.together.xyz/v1');
    await page.click('.ai-chat-list-models');
    await page.waitForFunction(() => /2 models/.test(document.querySelector('.ai-chat-models-line')?.textContent || ''));
    assert.equal(requests.length, before + 1);
    assert.equal(requests.at(-1).url, 'https://api.together.xyz/v1/models');
    assert.equal(requests.at(-1).headers.authorization, 'Bearer together-key-0123');
    assert.equal(await page.inputValue('#ai-chat-model-input'), 'model-a', 'the first it has');
    // Another address: the key is not for it.
    await page.fill('#ai-chat-custom-url', 'https://gw.example.com/v1');
    await page.dispatchEvent('#ai-chat-custom-url', 'change');
    await page.waitForFunction(() => /for https:\/\/api\.together\.xyz/.test(document.querySelector('.ai-chat-key-state')?.textContent || ''));
    await page.click('.ai-chat-start');
    await page.waitForFunction(() => /Paste an API key/.test(document.querySelector('.ai-chat-setup-error')?.textContent || ''));
    assert.equal(requests.length, before + 1, 'nothing sent to the other address');
    await page.fill('#ai-chat-custom-url', 'https://api.together.xyz/v1');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.modal-overlay.show');
    await page.click('.modal-overlay.show .modal-btn-confirm');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.match(await page.textContent('.ai-chat-model'), /Other \(OpenAI-compatible\).*model-a/);
    await sendMessage(page, 'Plot the wave');
    await page.waitForFunction(() => (document.querySelector('.ai-chat-log')?.textContent.match(/Plotted wave\./g) || []).length >= 1 && !document.querySelector('.ai-chat-stop:not([hidden])'), null, { timeout: 30000 });
    assert.equal(requests.at(-1).url, 'https://api.together.xyz/v1/chat/completions');
    assert.equal(requests.at(-1).headers.authorization, 'Bearer together-key-0123');
    await waitIdle(page);

    // Another "Other" address: its own key, its own prices, and a new
    // conversation, after the user's yes. Cancel keeps all as it was.
    const togetherHistory = await page.evaluate(() => window.app._aiChat.conversation.history.length);
    assert.ok(togetherHistory >= 4, 'a conversation with tool results');
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.fill('#ai-chat-custom-url', 'https://gw.example.com/v1');
    await page.dispatchEvent('#ai-chat-custom-url', 'change');
    await page.waitForFunction(() => document.querySelector('#ai-chat-price-in')?.value === '');
    await page.fill('#ai-chat-key', 'gw-key-0123');
    await page.fill('#ai-chat-price-in', '1');
    await page.fill('#ai-chat-price-out', '2');
    const beforeMove = requests.length;
    await page.click('.ai-chat-start');
    await page.waitForSelector('.modal-overlay.show');
    assert.match(await page.textContent('.modal-overlay.show'), /Change the address\?/);
    await page.click('.modal-overlay.show .modal-btn-cancel');
    await page.waitForSelector('.modal-overlay.show', { state: 'detached' }).catch(() => {});
    const kept = await page.evaluate(async () => ({
        history: window.app._aiChat.conversation?.history.length,
        base: window.app._aiChat.conversation?.base,
        together: await window.app._aiChatHasKey('custom', 'https://api.together.xyz'),
        gw: await window.app._aiChatHasKey('custom', 'https://gw.example.com'),
        settings: window.app._aiChatSettings().customBase,
    }));
    assert.deepEqual(kept, { history: togetherHistory, base: 'https://api.together.xyz', together: true, gw: false, settings: 'https://api.together.xyz' },
        'Cancel: the conversation, its address and its key as they were');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.modal-overlay.show');
    await page.click('.modal-overlay.show .modal-btn-confirm');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    await sendMessage(page, 'Plot the wave at the gateway');
    await page.waitForFunction(() => /Plotted wave\./.test(document.querySelector('.ai-chat-log')?.textContent || '') && !document.querySelector('.ai-chat-stop:not([hidden])'), null, { timeout: 30000 });
    await waitIdle(page);
    const gwPosts = requests.slice(beforeMove).filter(entry => entry.body);
    assert.ok(gwPosts.length >= 1 && gwPosts.every(entry => entry.url.startsWith('https://gw.example.com/v1/')), 'all to the new address');
    assert.equal(gwPosts[0].headers.authorization, 'Bearer gw-key-0123');
    const firstMessages = gwPosts[0].body.messages;
    assert.deepEqual(firstMessages.map(message => message.role), ['system', 'user'], 'nothing of the other service\'s conversation');
    assert.equal(firstMessages[1].content, 'Plot the wave at the gateway');
    // No usage reported: said, and no cost, though a price is set.
    const gwMeta = await page.$$eval('.ai-chat-meta', nodes => nodes.map(node => node.textContent));
    assert.ok(gwMeta.length >= 1 && gwMeta.every(text => /did not report/.test(text) && !/US\$/.test(text)), `no usage, no cost (${gwMeta})`);
    assert.match(await page.textContent('.ai-chat-total'), /at least .* tokens; some replies came without their count/);
    // The price is the gateway's alone.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#ai-chat-price-in')?.value === '1');
    await page.fill('#ai-chat-custom-url', 'https://api.together.xyz/v1');
    await page.dispatchEvent('#ai-chat-custom-url', 'change');
    await page.waitForFunction(() => document.querySelector('#ai-chat-price-in')?.value === '', null, { timeout: 5000 });
    await page.click('.ai-chat-back');

    // Groq on its free tier, in the user's word: tokens, and no price.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'groq');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'openai/gpt-oss-20b');
    assert.equal(await page.isVisible('#ai-chat-free-tier'), true);
    assert.equal(await page.isChecked('#ai-chat-free-tier'), false, 'prices unless the user says the key is free');
    assert.equal(await page.isVisible('.ai-chat-prices'), true);
    await page.check('#ai-chat-free-tier');
    assert.equal(await page.isVisible('.ai-chat-prices'), false, 'no prices for a free key');
    await page.fill('#ai-chat-key', 'groq-key-0123');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.modal-overlay.show');
    await page.click('.modal-overlay.show .modal-btn-confirm');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    await sendMessage(page, 'Plot the wave');
    await page.waitForFunction(() => /Plotted wave\./.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 30000 });
    await waitIdle(page);
    assert.equal(requests.at(-1).url, 'https://api.groq.com/openai/v1/chat/completions');
    // On demand: get_state and load_tools first, add_signal once loaded.
    const groqPosts = requests.filter(entry => entry.body && entry.url.startsWith('https://api.groq.com/'));
    assert.equal(groqPosts.length, 3);
    assert.deepEqual(groqPosts[0].body.tools.map(tool => tool.function.name), ['load_tools', 'get_state']);
    assert.deepEqual(groqPosts[1].body.tools.map(tool => tool.function.name), ['load_tools', 'get_state', 'add_signal']);
    assert.match(groqPosts[0].body.messages[0].content, /load the other tools you need with load_tools/);
    assert.ok(JSON.stringify(groqPosts[0].body.tools).length < 12000, 'a small request');
    const plottedGroq = await page.evaluate(() => window.app._aiRunner().call('get_state', { detail: 'full' }, { client: 'e2e', connection: 'check' }));
    assert.match(JSON.stringify(plottedGroq), /"wave"/, 'the signal is plotted');
    const freeMeta = await page.$$eval('.ai-chat-meta', nodes => nodes.map(node => node.textContent));
    assert.ok(freeMeta.length >= 2 && freeMeta.every(text => /tokens in/.test(text) && !/US\$/.test(text)), `tokens, no price (${freeMeta})`);
    assert.match(await page.textContent('.ai-chat-total'), /This conversation: .* tokens · free tier, no cost$/);
    // The box unticked: the estimate is back.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    assert.equal(await page.isChecked('#ai-chat-free-tier'), true, 'kept');
    assert.equal(await page.isVisible('#ai-chat-free-tier'), true);
    await page.uncheck('#ai-chat-free-tier');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.match(await page.textContent('.ai-chat-total'), /tokens · ≈ US\$/);
    // Not for a service without a free tier.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'mistral');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value === 'mistral-small-latest');
    assert.equal(await page.isVisible('#ai-chat-free-tier'), false);
    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - OpenAI-compatible services (web): Mistral at its host with a Bearer key, what leaves said, DeepSeek in China; "Other" at an https address, its key for that address alone; another address asks before a new conversation (Cancel keeps all), sends none of the old one, has its own prices, and a reply without usage shows no cost; a free Groq key shows no price; Groq loads its tools on demand');
}

// ─── The AI button of the top bar and its chooser ──────────────────────────
{
    const { page, context, errors } = await openApp();
    const button = page.locator('#ai-chat-btn');
    const menu = page.locator('#ai-menu');
    const chooser = action => page.locator(`#ai-menu [data-ai-action="${action}"]`);
    assert.equal(await button.isVisible(), true, 'the top bar shows the AI button');
    assert.equal(await button.locator('svg.ai-icon-art path').count(), 2, 'its sign: two sparkles');
    assert.equal(await button.getAttribute('aria-label'), 'AI');
    assert.equal(await button.getAttribute('aria-haspopup'), 'menu');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    // It opens a chooser: the chat here, with an API key, and the connection
    // of an AI app, which the web does not have and says so.
    await button.click();
    await menu.waitFor({ state: 'visible' });
    assert.equal(await button.getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#ai-menu [role="menuitem"]').count(), 3, 'two entries, and "Which one suits me?"');
    assert.match(await chooser('chat').innerText(), /Chat here[\s\S]*API key/, 'the chat says it takes an API key');
    assert.match(await chooser('connect').innerText(), /Connect your AI app[\s\S]*Desktop version only[\s\S]*subscription/, 'the connection: the desktop\'s, with a subscription');
    assert.equal(await chooser('which').innerText(), 'Which one suits me?');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.aiAction), 'chat', 'the focus on its first entry');
    // Keyboard: arrows move, Escape closes and gives the focus back.
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.aiAction), 'connect');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.aiAction), 'which');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.aiAction), 'chat', 'and wrap round');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'ai-chat-btn', 'Escape: the focus back on the button');
    assert.equal(await button.getAttribute('aria-expanded'), 'false');
    // A click outside closes it.
    await button.click();
    await menu.waitFor({ state: 'visible' });
    await page.mouse.click(5, 600);
    await menu.waitFor({ state: 'hidden' });
    // "Which one suits me?": the two compared over the blurred page, the free
    // Gemini key, each one's button; Escape closes it.
    await button.click();
    await chooser('which').click();
    await page.waitForSelector('.modal-overlay.show .ai-which-dialog');
    assert.equal(await menu.isVisible(), false, 'the chooser closes');
    assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('.modal-overlay.show')).backdropFilter), /blur/, 'the page behind is blurred');
    assert.equal(await page.textContent('#ai-which-title'), 'Which one suits me?');
    const whichCard = action => page.locator(`.ai-which-card[data-ai-which="${action}"]`);
    assert.match(await whichCard('chat').innerText(), /API key[\s\S]*web and the desktop/i, 'the chat: an API key, web and desktop');
    assert.match(await whichCard('connect').innerText(), /Claude Desktop[\s\S]*subscription you already have[\s\S]*desktop version only/i, 'the connection: an AI app, the subscription, desktop only');
    assert.equal(await whichCard('connect').locator('.ai-which-go').innerText(), 'Get the desktop version', 'on the web its button offers the desktop version');
    assert.match(await page.textContent('.ai-which-free'), /free Gemini API key, without a card, in most countries/, 'the free Gemini key');
    assert.equal(await page.getAttribute('.ai-which-free-link', 'href'), 'https://aistudio.google.com/apikey');
    assert.equal(await page.getAttribute('.ai-which-free-link', 'target'), '_blank');
    await page.waitForFunction(() => document.activeElement?.classList.contains('ai-which-go'), null, { timeout: 5000 }); // the focus on the first card's button
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ai-which-dialog'));
    // Its card's button opens the chat; "More in the Help" the AI topic.
    await page.evaluate(() => window.app.openAiWhich());
    await page.waitForSelector('.modal-overlay.show .ai-which-dialog');
    await whichCard('chat').locator('.ai-which-go').click();
    await page.waitForSelector('#ai-chat:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('.ai-which-dialog'));
    await page.evaluate(() => window.app.closeAiChat());
    await page.evaluate(() => window.app.openAiWhich());
    await page.waitForSelector('.modal-overlay.show .ai-which-dialog');
    // Each way's "See how it works": its demo in the animated guide.
    for (const [action, demo] of [['chat', 'Ask your data: the AI chat'], ['connect', 'Claude drives the app']]) {
        const link = whichCard(action).locator('.ai-which-demo');
        assert.match(await link.innerText(), /See how it works/, `${action}: a link to its demo`);
        await link.click();
        await page.waitForSelector('.guide-back.open .guide-item.on');
        await page.waitForFunction(() => !document.querySelector('.ai-which-dialog')); // it makes room for the guide
        assert.equal(await page.locator('.guide-item.on .guide-name').textContent(), demo, `${action}: the guide opens on its demo`);
        await page.click('.guide-x');
        await page.waitForFunction(() => !document.querySelector('.guide-back'));
        await page.evaluate(() => window.app.openAiWhich());
        await page.waitForSelector('.modal-overlay.show .ai-which-dialog');
    }
    await page.click('.ai-which-help');
    await page.waitForSelector('.help-backdrop');
    assert.equal(await page.getAttribute('#help-topic-19', 'aria-selected'), 'true', 'the Help opens on the AI topic');
    await page.click('.help-backdrop .help-modal-close');
    await page.waitForFunction(() => !document.querySelector('.help-backdrop'));
    // On the web, "Connect your AI app" says what it is and where it is.
    await button.click();
    await chooser('connect').click();
    await page.waitForSelector('.modal-overlay.show .ai-connect-web-dialog');
    assert.match(await page.textContent('.modal-overlay.show'), /desktop version[\s\S]*Chat here/, 'the desktop\'s, and the chat works here');
    await page.click('.modal-overlay.show .modal-btn-cancel');
    await page.waitForFunction(() => !document.querySelector('.modal-overlay.show'));
    // "Chat here" opens the panel; the button is marked while it is open, and
    // the chooser says so.
    await button.click();
    await chooser('chat').click();
    await page.waitForSelector('#ai-chat:not([hidden])');
    assert.equal(await page.textContent('#ai-chat-title'), 'AI chat', 'the panel is the AI chat');
    assert.equal(await button.evaluate(b => b.classList.contains('ai-chat-open')), true, 'marked while the panel is open');
    await button.click();
    assert.equal(await chooser('chat').locator('.ai-menu-state').innerText(), 'Open', 'the chooser says the chat is open');
    await page.keyboard.press('Escape');
    await page.click('.ai-chat-btn-close');
    await page.waitForSelector('#ai-chat', { state: 'hidden' });
    assert.equal(await button.evaluate(b => b.classList.contains('ai-chat-open')), false, 'and not once closed');
    // Each drawing of the sign has a gradient of its own.
    await page.click('#extra-menu-btn');
    const ids = await page.evaluate(() => [...document.querySelectorAll('.ai-icon-art linearGradient')].map(g => g.id));
    assert.ok(ids.length >= 3, `the top bar, the menu and the panel draw it (${ids.length})`);
    assert.equal(new Set(ids).size, ids.length, 'no two share a gradient id');
    // ☰ does not repeat what the button on screen offers.
    assert.equal(await page.locator('#extra-menu .extra-menu-heading, #extra-menu .extra-menu-ai-item').count(), 0, '☰ has no AI section while the button is there');
    await page.keyboard.press('Escape');
    // Minimised: its title bar in the corner; the title bar or AI ▸ Chat here brings it back.
    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat:not([hidden])');
    await page.click('.ai-chat-btn-minimize');
    assert.equal(await page.evaluate(() => document.getElementById('ai-chat').classList.contains('is-minimized')), true);
    assert.equal(await page.isVisible('#ai-chat .ai-chat-header'), true, 'the title bar stays');
    assert.equal(await page.isVisible('#ai-chat .ai-chat-setup') || await page.isVisible('#ai-chat .ai-chat-body'), false, 'the rest is folded');
    const corner = await page.locator('#ai-chat').boundingBox();
    const viewport = page.viewportSize();
    assert.ok(viewport.width - (corner.x + corner.width) < 40 && viewport.height - (corner.y + corner.height) < 40, 'in the bottom right corner');
    assert.equal(await button.evaluate(b => b.classList.contains('ai-chat-open')), false, 'minimised: AI is not marked');
    const minimizedState = await page.evaluate(() => window.app._aiRunner().call('get_state', { detail: 'full' }, { client: 'e2e', connection: 'check' }));
    assert.equal(minimizedState.result.layout?.assistant_panel?.minimized ?? minimizedState.result.assistant_panel?.minimized, true, 'get_state says so');
    await page.click('#ai-chat .ai-chat-title');
    assert.equal(await page.evaluate(() => document.getElementById('ai-chat').classList.contains('is-minimized')), false, 'its title bar brings it back');
    await page.click('.ai-chat-btn-minimize');
    await button.click();
    await chooser('chat').click();
    assert.equal(await page.evaluate(() => document.getElementById('ai-chat').classList.contains('is-minimized')), false, 'AI ▸ Chat here brings it back');
    assert.equal(await button.evaluate(b => b.classList.contains('ai-chat-open')), true);
    await page.evaluate(() => window.app.closeAiChat());
    // The web runs no server: no dot.
    assert.equal(await button.evaluate(b => b.classList.contains('ai-server-on')), false);
    await page.evaluate(() => window.app.setLanguage('es'));
    assert.equal(await button.getAttribute('aria-label'), 'IA', 'its name follows the language');
    await button.click();
    assert.match(await chooser('chat').innerText(), /Chatear aquí/, 'and the chooser');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.app.setLanguage('en'));
    // Where the bar has no room for it and the logo (1024 px), it steps
    // aside, and ☰ has its entries under an AI heading. Back with the room.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => document.getElementById('ai-chat-btn').classList.contains('top-bar-dropped'));
    assert.equal(await button.isVisible(), false, 'no room: the button steps aside');
    assert.equal(await page.evaluate(() => document.querySelector('.top-bar-left').classList.contains('as-logo')), true, 'the logo keeps its place');
    await page.click('#extra-menu-btn');
    assert.equal(await page.locator('#extra-menu .extra-menu-heading').innerText().then(t => t.trim().toUpperCase()), 'AI', '☰ has an AI heading');
    assert.equal(await page.locator('#extra-menu [data-action="extraAiChat"] .ai-icon').count(), 1, '☰ → AI chat carries the sign');
    assert.match(await page.locator('#extra-menu [data-action="extraAiChat"]').innerText(), /AI chat \(your API key\)/);
    assert.match(await page.locator('#extra-menu [data-action="extraAiAssistants"]').innerText(), /Connect your AI app \(your subscription\)[\s\S]*Desktop version only/, '☰ → the connection, the desktop\'s');
    assert.equal(await page.locator('#extra-menu [data-action="aiWhichButton"]').innerText().then(t => t.replace(/^\?\s*/, '').trim()), 'Which one suits me?', '☰ → AI → Which one suits me?');
    await page.locator('#extra-menu [data-action="extraAiChat"]').click();
    await page.waitForSelector('#ai-chat:not([hidden])');
    await page.evaluate(() => window.app.closeAiChat());
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.waitForFunction(() => !document.getElementById('ai-chat-btn').classList.contains('top-bar-dropped'));
    assert.equal(await button.isVisible(), true, 'room again: the button is back');
    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - the top bar: the AI button opens a chooser (chat here with an API key; connect your AI app, the desktop\'s on the web), by keyboard too; ☰ → AI only where the bar has no room for the button; marked while the chat is open, minimised to its title bar, aside where there is no room; no server dot on the web');
}

// ─── A phone: the panel is a sheet over the screen ─────────────────────────
{
    const { page, context, errors } = await openApp({ device: devices['iPhone 13'] });
    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat .ai-chat-setup:not([hidden])');
    const viewport = page.viewportSize();
    const box = await page.locator('#ai-chat').boundingBox();
    assert.ok(box.x >= 0 && box.x < 12 && box.x + box.width <= viewport.width && viewport.width - (box.x + box.width) < 12, `the width of the screen (${JSON.stringify(box)})`);
    assert.ok(box.y >= 0 && box.y < 60 && box.y + box.height <= viewport.height, `its height (${JSON.stringify(box)})`);
    // Nothing wider than the panel: no control cut at its edge.
    const overflow = await page.evaluate(() => {
        const setup = document.querySelector('.ai-chat-setup');
        const right = setup.getBoundingClientRect().right;
        const out = [...setup.querySelectorAll('input, select, button, a')]
            .filter(node => node.offsetParent && node.getBoundingClientRect().right > right + 1)
            .map(node => node.className || node.id || node.tagName);
        return { scroll: setup.scrollWidth - setup.clientWidth, out };
    });
    assert.deepEqual(overflow, { scroll: 0, out: [] }, 'nothing past the right edge');
    // Fields at 16 px: iOS does not zoom into them.
    const sizes = await page.$$eval('#ai-chat-provider, #ai-chat-model-pick, #ai-chat-key', nodes => nodes.map(node => parseFloat(getComputedStyle(node).fontSize)));
    assert.ok(sizes.every(size => size >= 16), `fields at 16 px (${sizes})`);
    // The text field's hint names no Shift key a phone does not have, and fits.
    assert.equal(await page.getAttribute('.ai-chat-input', 'placeholder'), 'Ask the assistant…');
    // Not dragged by its title.
    const header = await page.locator('#ai-chat .ai-chat-title').boundingBox();
    await page.mouse.move(header.x + 5, header.y + 5);
    await page.mouse.down();
    await page.mouse.move(header.x + 5, header.y + 200);
    await page.mouse.up();
    assert.equal((await page.locator('#ai-chat').boundingBox()).y, box.y, 'it stays');
    // Minimised: its title bar in the corner, still.
    await page.click('.ai-chat-btn-minimize');
    const corner = await page.locator('#ai-chat').boundingBox();
    assert.ok(corner.height < 80 && viewport.height - (corner.y + corner.height) < 40, 'its title bar at the bottom');
    // Minimised, dragged off the app's buttons: it moves, and stays minimised.
    const grab = { x: corner.x + 30, y: corner.y + corner.height / 2 };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x - 60, grab.y - 100, { steps: 5 });
    await page.mouse.move(grab.x - 100, grab.y - 220, { steps: 5 });
    await page.mouse.up();
    const moved = await page.locator('#ai-chat').boundingBox();
    assert.ok(Math.abs(moved.y - (corner.y - 220)) < 3 && Math.abs(moved.x - (corner.x - 100)) < 3, `moved with the pointer (${JSON.stringify({ corner, moved })})`);
    assert.equal(await page.$eval('#ai-chat', node => node.classList.contains('is-minimized')), true, 'a drag does not open it');
    // Never past the screen's edge.
    await page.mouse.move(moved.x + 30, moved.y + 10);
    await page.mouse.down();
    await page.mouse.move(moved.x + 30, moved.y + 10 + viewport.height, { steps: 4 });
    await page.mouse.up();
    const low = await page.locator('#ai-chat').boundingBox();
    assert.ok(low.y + low.height <= viewport.height + 0.5, `within the screen (${JSON.stringify(low)})`);
    await page.mouse.move(low.x + 30, low.y + 10);
    await page.mouse.down();
    await page.mouse.move(moved.x + 30, moved.y + 10, { steps: 4 });
    await page.mouse.up();
    // A tap opens it; minimised again, where it was dragged.
    await page.click('#ai-chat .ai-chat-title');
    await page.waitForFunction(() => !document.querySelector('#ai-chat').classList.contains('is-minimized'));
    await page.click('.ai-chat-btn-minimize');
    const again = await page.locator('#ai-chat').boundingBox();
    assert.ok(Math.abs(again.y - moved.y) < 3 && Math.abs(again.x - moved.x) < 3, 'minimised where it was dragged');
    assert.match(await page.evaluate(() => localStorage.getItem('omv-ai-chat-minimized')), /"bottom":\d+/, 'remembered');
    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - a phone: the panel takes the screen, nothing cut at its edge, fields iOS does not zoom into, not dragged; minimised, dragged off the app\'s buttons');
}

// ─── Desktop (stubbed main process) ─────────────────────────────────────────
{
    const { page, context, errors } = await openApp({ desktop: true });
    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat .ai-chat-setup:not([hidden])');
    await page.waitForFunction(() => /No key yet/.test(document.querySelector('.ai-chat-key-state')?.textContent || ''));
    assert.match(await page.textContent('.ai-chat-check'), /Remember it on this computer/);
    await page.fill('#ai-chat-key', KEY);
    await page.check('#ai-chat-remember');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.deepEqual(await page.evaluate(() => window.__chatKeys), [{ provider: 'anthropic', key: KEY, remember: true }]);
    await sendMessage(page, 'Hi');
    await page.waitForFunction(() => /Hello from the desktop/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 20000 });
    const sent = await page.evaluate(() => window.__chatSent);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].provider, 'anthropic');
    assert.equal(sent[0].request.path, '/v1/messages');
    assert.ok(!JSON.stringify(sent).includes(KEY), 'the page sends no key on the desktop');
    assert.equal(await page.evaluate(() => localStorage.getItem('omv-ai-chat-key-anthropic')), null);

    // A local model: the address goes to the main process with the request.
    await page.click('.ai-chat-btn-settings');
    await page.waitForSelector('.ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'local');
    await page.fill('#ai-chat-local-url', 'http://localhost:9931');
    await page.fill('#ai-chat-model-input', 'llama3.2');
    await page.click('.ai-chat-start');
    // Another provider: asked first, then a new conversation.
    await page.waitForSelector('.modal-overlay.show');
    assert.match(await page.textContent('.modal-overlay.show'), /Change the provider/);
    await page.click('.modal-overlay.show .modal-btn-confirm');
    await page.waitForSelector('.ai-chat-body:not([hidden])');
    assert.match(await page.textContent('.ai-chat-log'), /Ask about the open files/, 'yes: a new conversation');
    await sendMessage(page, 'Hi');
    await page.waitForFunction(() => /Hello from the local model/.test(document.querySelector('.ai-chat-log')?.textContent || ''), null, { timeout: 20000 });
    const local = (await page.evaluate(() => window.__chatSent)).at(-1);
    assert.equal(local.provider, 'local');
    assert.equal(local.base, 'http://localhost:9931');
    assert.equal(local.request.path, '/v1/chat/completions');
    // The MCP server's state is a dot on the Assistant button.
    const button = page.locator('#ai-chat-btn');
    const dot = () => button.evaluate(b => ['ai-server-on', 'ai-server-active', 'ai-server-paused'].filter(c => b.classList.contains(c)).join(' '));
    assert.equal(await dot(), '', 'no dot while the server is off');
    await page.evaluate(() => { window.app._aiStatus = { ...(window.app._aiStatus || {}), running: true }; window.app._aiSyncTopbar(); });
    assert.equal(await dot(), 'ai-server-on', 'on: the dot');
    assert.match(await button.getAttribute('title'), /\n/, 'its tooltip says the server state too');
    await page.evaluate(() => { window.app._aiLastCallAt = Date.now(); window.app._aiSyncTopbar(); });
    assert.equal(await dot(), 'ai-server-on ai-server-active', 'an app at work');
    await page.evaluate(() => { window.app._aiPaused = true; window.app._aiSyncTopbar(); });
    assert.equal(await dot(), 'ai-server-on ai-server-paused', 'paused');
    assert.equal(await page.locator('#ai-btn').count(), 0, 'no separate "AI" button');
    // The chooser says where the connection stands, and opens its settings.
    const state = () => page.locator('#ai-menu [data-ai-action="connect"] .ai-menu-state');
    await page.evaluate(() => window.app.closeAiChat());
    await button.click();
    assert.equal(await state().innerText(), 'Paused');
    assert.equal(await state().getAttribute('data-state'), 'paused');
    await page.evaluate(() => { window.app._aiPaused = false; window.app._aiLastClient = 'Claude Code'; window.app._aiSyncTopbar(); });
    assert.equal(await state().innerText(), 'At work: Claude Code', 'the open chooser follows the state');
    await page.evaluate(() => { window.app._aiLastCallAt = 0; window.app._aiSyncTopbar(); });
    assert.equal(await state().innerText(), 'On — last: Claude Code');
    await page.evaluate(() => { window.app._aiStatus = { ...window.app._aiStatus, running: false }; window.app._aiSyncTopbar(); });
    assert.equal(await state().innerText(), 'Off');
    assert.doesNotMatch(await page.locator('#ai-menu').innerText(), /Desktop version only/, 'the desktop has it');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.app.openAiWhich());
    await page.waitForSelector('.modal-overlay.show .ai-which-dialog');
    assert.equal(await page.locator('.ai-which-card[data-ai-which="connect"] .ai-which-go').innerText(), 'Connect your AI app', 'on the desktop its button connects');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ai-which-dialog'));
    await button.click();
    await page.locator('#ai-menu [data-ai-action="connect"]').click();
    // Escape closes the dialog on top once it is shown (.show, a frame later).
    await page.waitForSelector('.modal-overlay.show .ai-settings-dialog');
    assert.equal(await page.textContent('#ai-settings-title'), 'Connect your AI app', 'its settings');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ai-settings-dialog'));
    // ☰ → AI, where the bar has no room for the button.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => document.getElementById('ai-chat-btn').classList.contains('top-bar-dropped'));
    await page.click('#extra-menu-btn');
    assert.doesNotMatch(await page.locator('#extra-menu [data-action="extraAiAssistants"]').innerText(), /Desktop version only/);
    await page.locator('#extra-menu [data-action="extraAiAssistants"]').click();
    await page.waitForSelector('.modal-overlay.show .ai-settings-dialog');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ai-settings-dialog'));
    assert.deepEqual(errors, [], errors.join('\n'));
    await context.close();
    console.log('ok - desktop: the key goes to the main process, the requests carry none; a local model\'s address too');
}

await browser.close();
await server.close();
console.log('AI chat panel e2e passed.');
