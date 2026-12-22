// TEMP: the inspector's race, raw (frame.evaluate, Playwright's own) and held (page.evaluate, wrapped).
import { chromium } from 'playwright';
import '../support/e2e-navigation-log.mjs';
const b = await chromium.launch({ args: ['--js-flags=--expose-gc'] });
const page = await (await b.newContext()).newPage();
await page.setContent('<p>x</p>');
const body = () => new Promise(resolve => setTimeout(() => {
    resolve(42);
    let chain = Promise.resolve();
    for (let k = 0; k < 20; k++) chain = chain.then(() => { const junk = []; for (let j = 0; j < 2000; j++) junk.push({ j }); return junk.length; });
    queueMicrotask(() => globalThis.gc());
}, 5));
for (const [label, run] of [['raw', () => page.mainFrame().evaluate(body)], ['held', () => page.evaluate(body)]]) {
    let lost = 0;
    for (let i = 0; i < 40; i++) {
        try { if (await run() !== 42) throw new Error('wrong'); } catch (e) { lost++; }
    }
    console.log(`race ${label}: lost ${lost} of 40`);
}
await b.close();
