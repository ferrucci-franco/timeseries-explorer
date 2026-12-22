// TEMP (flake hunt): a trace of the data tool path and of worker messages.
import { chromium } from 'playwright';
const launch = chromium.launch.bind(chromium);
chromium.launch = async (opts = {}) => {
    const b = await launch(opts);
    const nc = b.newContext.bind(b);
    b.newContext = async (...a) => {
        const c = await nc(...a);
        await c.addInitScript(() => {
            const t0 = performance.now();
            const trace = globalThis.__huntTrace = [];
            const note = (s) => { trace.push(`${Math.round(performance.now() - t0)} ${s}`); if (trace.length > 400) trace.shift(); };
            let workers = 0;
            const W = globalThis.Worker;
            globalThis.Worker = class extends W {
                constructor(url, opts) {
                    super(url, opts);
                    this.__n = ++workers;
                    note(`worker#${this.__n} new ${String(url).slice(-60)}`);
                    super.addEventListener('message', (e) => note(`worker#${this.__n} -> ${e.data?.id ?? ''} ${e.data?.ok ?? ''}`));
                    super.addEventListener('error', (e) => note(`worker#${this.__n} error ${e.message}`));
                }
                postMessage(m, tr) { note(`worker#${this.__n} <- ${m?.id ?? ''} ${m?.op ?? ''}`); return super.postMessage(m, tr); }
                terminate() { note(`worker#${this.__n} terminate`); return super.terminate(); }
            };
            const wrapWhenReady = () => {
                const app = globalThis.app;
                if (!app?.plotManager) return setTimeout(wrapWhenReady, 200);
                for (const name of ['_runDataToolFromFields', '_runDataToolFromFieldsAs', '_createDataToolVariable', '_buildDataToolResultOffThread', '_beginDataToolBusy', '_syncDataTools', '_buildDataToolResult']) {
                    const original = app[name];
                    if (typeof original !== 'function') continue;
                    app[name] = function(...args) {
                        note(`${name} start`);
                        let out;
                        try { out = original.apply(this, args); } catch (err) { note(`${name} threw ${err?.message}`); throw err; }
                        if (out && typeof out.then === 'function') out.then(() => note(`${name} resolved`), (err) => note(`${name} rejected ${err?.message}`));
                        else note(`${name} returned`);
                        return out;
                    };
                }
                const runner = app._aiRunner();
                const call = runner.call;
                runner.call = (name, ...rest) => {
                    note(`call ${name} start`);
                    const out = call(name, ...rest);
                    out.then(() => note(`call ${name} resolved`), (err) => note(`call ${name} rejected ${err?.message}`));
                    return out;
                };
                note('wrapped');
            };
            wrapWhenReady();
        });
        return c;
    };
    return b;
};
