// Interactive test driver: one real app page, controlled over HTTP on 127.0.0.1:7788.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';

const OUT = process.env.OUT || '<scratch>/ai';
fs.mkdirSync(OUT, { recursive: true });
// PREVIEW=1 (evaluation 1.0.0): serve the build in dist/ of the working
// folder (vite preview), not the development server, so the app is the commit's.
const server = process.env.PREVIEW
    ? await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 4173, strictPort: false } })
    : await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: false } });
if (!process.env.PREVIEW) await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: [`--proxy-server=${process.env.HTTPS_PROXY}`, '--proxy-bypass-list=127.0.0.1;localhost'] });
let context, page, errors = [], net = [], dialogs = [];
let shotN = 0;

async function open(lang = 'en') {
    if (context) await context.close();
    context = await browser.newContext({ viewport: { width: 1500, height: 950 }, ignoreHTTPSErrors: true, locale: lang, acceptDownloads: true });
    await context.route('https://cdn.jsdelivr.net/**', async route => {
        const name = route.request().url().split('?')[0].split('/').pop();
        const f = path.join('<scratch>/pyo/pyodide', name);
        if (fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), headers: { 'access-control-allow-origin': '*', 'content-type': name.endsWith('.json') ? 'application/json' : name.endsWith('.js') || name.endsWith('.mjs') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } });
        errors.push('jsdelivr miss: ' + name); return route.fulfill({ status: 404, body: '' });
    });
    page = await context.newPage();
    errors = []; net = [];
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 400)}`); });
    page.on('response', r => { if (r.url().includes('googleapis')) net.push({ t: Date.now(), status: r.status(), url: r.url().replace(/\?.*/, '') }); });
    page.on('download', d => { const p = path.join(OUT, 'dl-' + d.suggestedFilename()); d.saveAs(p).then(() => dialogs.push({ download: p })); });
    await page.goto(url);
    await page.waitForFunction(() => window.app?.plotManager && document.querySelector('.layout-panel'), null, { timeout: 90000 });
    if (lang !== 'en') await page.evaluate(l => window.i18n?.setLanguage?.(l), lang).catch(() => {});
    return 'opened';
}

async function setupChat({ model = 'gemini-2.5-flash-lite', level = null } = {}) {
    if (level) await page.evaluate(l => localStorage.setItem('omv-ai-privacy', l), level);
    // The AI button opens a chooser (chat or connect an AI app) since #593: open the chat itself.
    await page.evaluate(() => window.app.openAiChat());
    await page.waitForSelector('#ai-chat:not([hidden]) .ai-chat-setup:not([hidden])');
    await page.selectOption('#ai-chat-provider', 'google');
    await page.waitForFunction(() => document.querySelector('#ai-chat-model-input')?.value);
    if (model) await page.evaluate(m => { const i = document.querySelector('#ai-chat-model-input'); i.value = m; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); }, model);
    await page.fill('#ai-chat-key', '<placeholder-key>');
    await page.click('.ai-chat-start');
    await page.waitForSelector('.ai-chat-body:not([hidden])', { timeout: 20000 });
    return 'chat ready';
}

async function transcript(from = 0) {
    return page.evaluate(from => [...document.querySelectorAll('.ai-chat-log > *')].slice(from).map(n => {
        if (n.matches('.ai-chat-tool, details') || n.querySelector('details.ai-chat-tool')) {
            const det = n.matches('details') ? n : n.querySelector('details');
            const sum = det?.querySelector('summary')?.textContent || '';
            const body = det ? [...det.children].filter(c => c.tagName !== 'SUMMARY').map(c => c.textContent).join('\n') : n.textContent;
            return `[TOOL] ${sum}\n${body.slice(0, 1500)}`;
        }
        const tools = [...n.querySelectorAll('details')].map(d => `  [TOOL] ${d.querySelector('summary')?.textContent}\n    ${[...d.children].filter(c => c.tagName !== 'SUMMARY').map(c => c.textContent).join('\n    ').slice(0, 1500)}`);
        return `[${n.className}] ${tools.length ? n.cloneNode(true).textContent.slice(0, 200) + '\n' + tools.join('\n') : n.textContent.slice(0, 4000)}`;
    }), from);
}

async function ask(text, timeoutMs = 600000) {
    const before = await page.evaluate(() => document.querySelectorAll('.ai-chat-log > *').length);
    const netBefore = net.length;
    await page.fill('.ai-chat-input', text);
    await page.press('.ai-chat-input', 'Enter');
    await page.waitForTimeout(500);
    const t0 = Date.now();
    let reason = 'idle';
    while (true) {
        const st = await page.evaluate(() => ({ idle: !document.querySelector('.ai-chat-send')?.hidden, modal: !!document.querySelector('.modal-dialog-ai, .modal-dialog:not([hidden])'), modalText: document.querySelector('.modal-dialog-ai, .modal-dialog')?.textContent?.slice(0, 600) }));
        if (st.modal) { reason = 'DIALOG: ' + st.modalText; break; }
        if (st.idle) break;
        if (Date.now() - t0 > timeoutMs) { reason = 'TIMEOUT'; break; }
        await page.waitForTimeout(700);
    }
    const out = await transcript(before);
    return { reason, seconds: Math.round((Date.now() - t0) / 1000), requests: net.slice(netBefore).map(r => r.status).join(','), transcript: out, errors: errors.splice(0) };
}

async function answerDialog(yes) {
    await page.click(yes ? '.modal-dialog .modal-btn-confirm' : '.modal-dialog .modal-btn-cancel');
    return 'answered';
}

async function state(detail = 'full') {
    return page.evaluate(d => window.app._aiRunner().call('get_state', { detail: d }, { client: 'tester', connection: 'check' }), detail);
}

async function shot(name = '') {
    const p = path.join(OUT, `shot-${String(++shotN).padStart(3, '0')}${name ? '-' + name : ''}.png`);
    await page.screenshot({ path: p });
    return p;
}

// sheet (evaluation 1.0.0, E04): an Excel file of several sheets asks which
// to open; open that one alone.
async function load(files, lazy = false, sheet = null) {
    if (lazy) await page.evaluate(() => { window.__forceLazy = true; });
    const n0 = await page.evaluate(() => window.app.plotManager.files.size);
    let sheetAnswered = false;
    await page.setInputFiles('#file-input', files);
    // A MAT file asks which arrays to import: take them all, on the time the
    // picker auto-detects (a vector named t or time).
    for (let i = 0; i < 20; i++) {
        const picker = await page.$('.mat-picker-time-row select');
        if (picker) {
            await page.selectOption('.mat-picker-time-row select', '');
            await page.locator('.modal-dialog button', { hasText: /Import selected/ }).click();
            break;
        }
        if (!sheetAnswered && await page.$('.modal-dialog-excel-sheets')) {
            const found = await page.evaluate((wanted) => {
                const boxes = [...document.querySelectorAll('.modal-dialog-excel-sheets .excel-sheet-row:not(.excel-sheet-row-all) input')];
                if (wanted && !boxes.some(box => box.value === wanted)) return false;
                for (const box of boxes) {
                    const on = wanted ? box.value === wanted : box === boxes.find(b => !b.disabled);
                    if (box.checked !== on) box.click();
                }
                return true;
            }, sheet);
            if (!found) { errors.push(`load: no sheet named ${sheet}`); break; }
            await page.click('.modal-dialog-excel-sheets .modal-btn-confirm');
            sheetAnswered = true;
        }
        if (await page.evaluate(n => window.app.plotManager.files.size > n, n0)) break;
        await page.waitForTimeout(500);
    }
    await page.waitForFunction(n => window.app.plotManager.files.size >= n + 1 && [...window.app.plotManager.files.values()].at(-1)?.data, n0, { timeout: 120000 }).catch(e => errors.push('load: ' + e.message));
    await page.waitForTimeout(1000);
    return page.evaluate(() => [...window.app.plotManager.files.values()].map(f => ({ name: f.name, mode: f.data?._duckdb ? "lazy" : "memory", rows: f.data?._duckdb ? f.data.rowCount ?? null : f.data?.time?.length ?? null })));
}

const handlers = {
    open: b => open(b.lang), setup: b => setupChat(b), ask: b => ask(b.text, b.timeout),
    // send: the message alone, without waiting for the turn (a turn whose Cancel run.py presses).
    send: async b => { await page.fill('.ai-chat-input', b.text); await page.press('.ai-chat-input', 'Enter'); await page.waitForTimeout(500); return 'sent'; }, answer: b => answerDialog(b.yes !== false),
    state: b => state(b.detail), shot: b => shot(b.name), load: b => load(b.files, b.lazy, b.sheet), transcript: b => transcript(b.from || 0),
    eval: b => page.evaluate(new Function(`return (async () => { ${b.js} })()`)), net: () => net.slice(-30), errors: () => errors.splice(0),
    newchat: async () => { await page.click('.ai-chat-btn-new, [data-action="new"], .ai-chat-new').catch(e => errors.push(e.message)); return 'new'; },
};

http.createServer(async (req, res) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
        const name = req.url.slice(1).split('?')[0];
        try {
            const result = await handlers[name](body ? JSON.parse(body) : {});
            res.end(typeof result === 'string' ? result + '\n' : JSON.stringify(result, null, 1) + '\n');
        } catch (e) { res.statusCode = 500; res.end('ERROR ' + e.stack + '\n'); }
    });
}).listen(7788, '127.0.0.1', () => console.log('driver on 7788', url));
