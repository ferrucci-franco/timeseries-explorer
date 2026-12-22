// TEMP (flake hunt): every page collects garbage every 25 ms.
import { chromium } from 'playwright';
const launch = chromium.launch.bind(chromium);
chromium.launch = async (opts = {}) => {
    const b = await launch({ ...opts, args: [...(opts.args || []), '--js-flags=--expose-gc'] });
    const nc = b.newContext.bind(b);
    b.newContext = async (...a) => { const c = await nc(...a); await c.addInitScript(() => setInterval(() => globalThis.gc?.(), 25)); return c; };
    return b;
};
