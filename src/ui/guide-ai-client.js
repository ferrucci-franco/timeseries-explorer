// The AI app drawn beside the app, for the "Claude" demo — and the desktop
// side of the connection between the two.
//
// In the Full Desktop edition an AI app of the same computer (Claude Desktop,
// Claude Code, Codex…) drives this one over MCP: the main process runs a small
// server (electron/ai-mcp-server.cjs), and hands each call to the page through
// the bridge `omvDesktop.ai` (electron/preload.cjs). The guide runs the web app
// in a frame, where there is neither a main process nor an AI app. So this
// file stands in for both, in the guide's frame only:
//
//  - A window with a chat, a picture in HTML, at the right of the app's
//    (guide.js, a chapter's `beside`), in the guide's own page. It is NOT
//    Claude and does not claim to be: its title bar says it is simulated, it
//    has no logo, and it follows the real window only as far as a reader needs
//    to know where they are — a conversation, the calls it makes, a box to
//    type in, the connected app's name under it. It is dumb: the demo says
//    what is typed and what is answered, with the same waits as the rest, so
//    Pause stops it too. Its words come from the demo, in the reader's language.
//
//  - The bridge: on and off, connecting an app of the list, and the calls, in
//    the shape the main process gives them. `call()` is what an MCP client's
//    `tools/call` ends up as in the page.
//
// Everything after that is the app's own code, unchanged: the AI menu, the
// "Connect your AI app" dialog, the commands (src/ai/commands.js), the question
// before something is removed, the activity log. The answers the "AI" gives are
// made of what those commands returned.
//
// Outside the guide nothing of this exists: the bridge is installed on the
// frame's window by the demo that asks for it, and refuses any other page.

const CSS = `
.gai{--b:#faf9f5; --t:#26251f; --m:#75736a; --l:#e3e0d5; --u:#eeebe0; --f:#fff; --a:#b4552d;
  position:absolute; inset:14px 14px 14px 12px; display:flex; flex-direction:column; box-sizing:border-box; border-radius:10px; border:1px solid #0b1220; overflow:hidden;
  background:var(--b); color:var(--t); font:15px/1.45 system-ui,sans-serif; box-shadow:0 10px 28px rgba(0,0,0,.45); transition:opacity .25s, transform .25s}
body.theme-dark .gai{--b:#262624; --t:#f1efe7; --m:#a8a59a; --l:#3d3c38; --u:#383733; --f:#30302d; --a:#d98a63}
.gai.off{opacity:0; transform:scale(.94)}
.gai-title{display:flex; align-items:center; gap:8px; flex:none; height:32px; padding:0 6px 0 12px; border-bottom:1px solid var(--l); font-weight:600; font-size:13px; color:var(--m)}
.gai-title .sp{flex:1}
.gai-title .w{padding:0 7px}
.gai-x{padding:3px 9px; border-radius:5px; color:var(--t)}
.gai-log{flex:1; min-height:0; overflow:hidden; display:flex; flex-direction:column; gap:12px; padding:16px 16px 6px}
.gai-log>:first-child{margin-top:auto}
.gai-hello{margin:auto; font-size:22px; color:var(--m); text-align:center}
.gai-user{align-self:flex-end; max-width:88%; padding:9px 13px; border-radius:14px; background:var(--u)}
.gai-text b{font-weight:700}
.gai-call{display:flex; align-items:center; gap:8px; padding:6px 10px; border:1px solid var(--l); border-radius:9px; color:var(--m); font-size:13px}
.gai-call code{color:var(--t); font:12.5px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.gai-call i{width:11px; height:11px; box-sizing:border-box; border-radius:50%; border:2px solid var(--l); border-top-color:var(--a); animation:gai-spin .8s linear infinite}
.gai-call.done i,.gai-call.no i{animation:none; border:0; width:auto; height:auto; font-style:normal; font-weight:700}
.gai-call.done i::before{content:'✓'; color:#3c8a4e}
.gai-call.no i::before{content:'✕'; color:#c0392b}
@keyframes gai-spin{to{transform:rotate(1turn)}}
.gai-ask{padding:11px 13px; border:1px solid var(--a); border-radius:11px; background:var(--f)}
.gai-ask-b{display:flex; justify-content:flex-end; gap:8px; margin-top:9px}
.gai-ask-b span{padding:5px 13px; border-radius:8px; border:1px solid var(--l); font-size:14px}
.gai-ask-b .yes{background:var(--t); color:var(--b); border-color:var(--t); font-weight:600}
.gai-box{flex:none; margin:8px 14px 14px; padding:11px 12px 9px; border:1px solid var(--l); border-radius:14px; background:var(--f)}
.gai-input{min-height:44px}
.gai-input.hint{color:var(--m)}
.gai-input.typing::after{content:''; display:inline-block; width:2px; height:1.05em; margin-left:1px; vertical-align:-.15em; background:var(--t)}
.gai-foot{display:flex; align-items:center; gap:8px; margin-top:6px; font-size:12.5px; color:var(--m)}
.gai-foot .sp{flex:1}
.gai-chip{padding:3px 9px; border-radius:20px; border:1px solid var(--l)}
.gai-chip::before{content:''; display:inline-block; width:7px; height:7px; margin-right:6px; border-radius:50%; background:#3c8a4e}
.gai-chip.new{animation:gai-new 1s ease-out 2}
@keyframes gai-new{0%{box-shadow:0 0 0 0 rgba(60,138,78,.7)} to{box-shadow:0 0 0 12px rgba(60,138,78,0)}}
.gai-send{display:grid; place-items:center; width:30px; height:30px; border-radius:9px; background:var(--a); color:#fff; font-weight:700}
.gai-icon{position:absolute; left:50%; top:42%; width:96px; margin-left:-48px; text-align:center; color:#fff; font:600 15px/1.3 system-ui,sans-serif}
.gai-icon span{display:grid; place-items:center; width:64px; height:64px; margin:0 auto 7px; border-radius:15px; background:#b4552d; color:#fff; font-size:34px; box-shadow:0 5px 16px rgba(0,0,0,.4)}
.gai [hidden],.gai-icon[hidden]{display:none}`;

const ENDPOINT = 'http://127.0.0.1:47800/mcp';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * Build the AI app's window beside the app, and install the bridge on the
 * frame's window.
 *
 * @param {object} d the demo (its waits)
 * @param {HTMLElement} host the desktop beside the app (in the guide's page)
 * @param {{ client: string, id: string, title: string, hello: string, placeholder: string,
 *   allow: string, deny: string }} options
 *   `client` is the app's name, as its calls carry it; `id` its id in the
 *   app's list (src/ai/clients.js); the rest its words, in the reader's language
 */
export function createAiClientStage(d, host, options) {
    const { W } = d;
    // The guide's frame, and nothing else: this turns a page into "the desktop
    // edition", with a program that may drive it.
    if (!W.document.documentElement.classList.contains('demo') || !/[?&]demo(&|=|$)/.test(W.location.search)) {
        throw new Error('guide: the stand-in AI app belongs to the guide\'s frame');
    }
    if (!host || host.hidden) throw new Error('guide: the stand-in AI app needs room beside the app (the chapter\'s `beside`)');
    const { client, id, title, hello, placeholder, allow, deny } = options;
    const doc = host.ownerDocument;
    if (!doc.getElementById('gai-style')) {
        const style = doc.createElement('style');
        style.id = 'gai-style';
        style.textContent = CSS;
        doc.head.appendChild(style);
    }
    host.innerHTML = `
      <div class="gai-icon" hidden><span>C</span>${esc(client)}</div>
      <div class="gai">
        <div class="gai-title"><span>${esc(title)}</span><span class="sp"></span><span class="w">–</span><span class="w">□</span><span class="gai-x">✕</span></div>
        <div class="gai-log"><div class="gai-hello">${esc(hello)}</div></div>
        <div class="gai-box"><div class="gai-input hint">${esc(placeholder)}</div>
          <div class="gai-foot"><span class="gai-chip" hidden>time-series-explorer</span><span class="sp"></span><span class="gai-send">↑</span></div></div>
      </div>`;
    const q = (s) => host.querySelector(s);
    const el = { window: q('.gai'), close: q('.gai-x'), icon: q('.gai-icon'), log: q('.gai-log'), box: q('.gai-box'), input: q('.gai-input'), send: q('.gai-send'), chip: q('.gai-chip') };

    // ── The main process: what electron/preload.cjs gives the page ──
    const state = { running: false, connected: false };
    const status = () => ({
        enabled: state.running, running: state.running, url: state.running ? ENDPOINT : '', token: 'demo',
        bridge: { command: 'C:\\Apps\\Time Series Explorer.exe', args: ['mcp-stdio-bridge.cjs'], env: { ELECTRON_RUN_AS_NODE: '1' } },
    });
    const statuses = () => ({
        'claude-code': { state: 'not-connected' }, 'claude-desktop': { state: 'not-connected' }, codex: { state: 'not-connected' },
        [id]: { state: state.connected ? 'connected' : 'not-connected' },
    });
    let onCall = null;
    let onStatus = null;
    let seq = 0;
    const pending = new Map();
    const connect = (on) => async (which) => {
        await d.wait(500);
        if (which === id) state.connected = on;
        return { ok: which === id, statuses: statuses() };
    };
    W.omvDesktop = {
        platform: 'demo',
        setTheme() {},
        setSpellcheck() {},
        ai: {
            getStatus: async () => status(),
            setEnabled: async (on) => {
                state.running = !!on;
                onStatus?.(status());
                return status();
            },
            newToken: async () => status(),
            clients: async () => statuses(),
            connectClient: connect(true),
            disconnectClient: connect(false),
            ready() {},
            reply(callId, answer) {
                pending.get(callId)?.(answer);
                pending.delete(callId);
            },
            onCall(callback) { onCall = callback; return () => { onCall = null; }; },
            onCancel: () => () => {},
            onStatus(callback) { onStatus = callback; return () => { onStatus = null; }; },
        },
    };
    // The frame's app was told at start-up that it is the web version. It is
    // asked again now that the bridge is there, the way it asks at start-up.
    const app = W.app;
    app.capabilities = { ...app.capabilities, runtime: 'full-desktop', label: 'Full Desktop', isDesktop: true, canUseLiveUpdate: true, canUseLocalPath: true };
    app._applyCapabilitiesToUi?.();
    app._updateActionButtons?.();
    app._aiInit();

    const add = (className, html = '') => {
        el.log.querySelector('.gai-hello')?.remove();
        const node = doc.createElement('div');
        node.className = className;
        node.innerHTML = html;
        el.log.append(node);
        // The conversation keeps its end in view, as a chat does.
        el.log.scrollTop = el.log.scrollHeight;
        return node;
    };

    return {
        el,
        state,

        /** Quit the app: its window goes, its icon stays on the desktop. */
        async quit() {
            el.window.classList.add('off');
            await d.wait(320);
            el.window.hidden = true;
            el.icon.hidden = false;
        },

        /** Open it again: it reads its settings, and finds the server written there. */
        async start() {
            el.icon.hidden = true;
            el.window.hidden = false;
            el.chip.hidden = !state.connected;
            await d.wait(60);
            el.window.classList.remove('off');
            await d.wait(400);
            el.chip.classList.toggle('new', state.connected);
        },

        /** What the person types, letter by letter, and `send` sends. */
        async type(text, speed = 34) {
            el.input.textContent = '';
            el.input.classList.remove('hint');
            el.input.classList.add('typing');
            for (const letter of text) {
                el.input.textContent += letter;
                await d.wait(speed);
            }
        },
        send() {
            const text = el.input.textContent;
            el.input.classList.remove('typing');
            el.input.classList.add('hint');
            el.input.textContent = placeholder;
            add('gai-user', esc(text));
        },

        /** The AI app's own question before it uses the server: where its Yes is. */
        ask(html) {
            const node = add('gai-ask', `<div>${html}</div><div class="gai-ask-b"><span>${esc(deny)}</span><span class="yes">${esc(allow)}</span></div>`);
            return { yes: node.querySelector('.yes'), done: () => node.remove() };
        },

        /** One call to the app, as an MCP client makes it; resolves to its answer. */
        async call(name, args = {}, { think = 650 } = {}) {
            if (!state.running || !state.connected || !onCall) throw new Error('guide: the AI app is not connected');
            const line = add('gai-call', `<i></i><code>${esc(name)}</code>`);
            await d.wait(think);
            const callId = `demo-${++seq}`;
            const answer = await new Promise((resolve) => {
                pending.set(callId, resolve);
                onCall({ id: callId, name, args, client, connection: 'demo' });
            });
            d.check();
            line.classList.add(answer?.ok === false ? 'no' : 'done');
            return answer;
        },

        /** The AI's text, a few words at a time. `html` may hold <b>. */
        async answer(html) {
            const node = add('gai-text');
            const words = html.split(/(?<=\s)|(?<=[，。：；])/);
            let shown = '';
            for (const word of words) {
                shown += word;
                // (a <b> cut in two is closed by the browser)
                node.innerHTML = shown;
                el.log.scrollTop = el.log.scrollHeight;
                await d.wait(45);
            }
            return node;
        },
    };
}
