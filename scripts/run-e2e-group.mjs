// Run the browser checks: all of them, or one of the groups CI runs in parallel.
//
//   npm run e2e                 every check, one after the other (as before)
//   npm run e2e:group -- 2      the checks of group 2 (what "Browser checks (2/8)" runs)
//   npm run e2e:group -- all --keep-going --timings=times.json
//                               every check even after a failure, and how long
//                               each took: what the groups are balanced with
//
// The groups are dealt out in scripts/e2e-groups.mjs. A check stops the run when it
// fails, like the `&&` chain this replaces, unless --keep-going is given.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { E2E_GROUPS } from './e2e-groups.mjs';

const args = process.argv.slice(2);
const which = args.find(arg => !arg.startsWith('--')) || 'all';
const keepGoing = args.includes('--keep-going');
const timingsFile = args.find(arg => arg.startsWith('--timings='))?.slice('--timings='.length);
const index = Number(which);
if (which !== 'all' && !(Number.isInteger(index) && index >= 1 && index <= E2E_GROUPS.length)) {
    console.error(`Usage: npm run e2e:group -- <1…${E2E_GROUPS.length} | all> [--keep-going] [--timings=file.json]`);
    process.exit(2);
}
const scripts = which === 'all' ? E2E_GROUPS.flat() : E2E_GROUPS[index - 1];
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('npm_execpath is unavailable; run this through npm run e2e or npm run e2e:group');

const label = which === 'all' ? 'all groups' : `group ${index} of ${E2E_GROUPS.length}`;
console.log(`Browser checks, ${label}: ${scripts.length} checks`);
const times = [];
const failed = [];
const started = Date.now();
for (const script of scripts) {
    console.log(`\n===== ${script} =====`);
    const t0 = Date.now();
    const result = spawnSync(process.execPath, [npmCli, 'run', script], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: process.env,
        stdio: 'inherit',
        shell: false,
    });
    const seconds = Math.round((Date.now() - t0) / 100) / 10;
    const ok = !result.error && result.status === 0;
    times.push({ script, seconds, ok });
    console.log(`----- ${script}: ${ok ? 'passed' : 'FAILED'} in ${seconds} s`);
    if (!ok) {
        failed.push(script);
        if (!keepGoing) break;
    }
}
// How long each took, slowest first: the numbers the groups are balanced with.
console.log(`\nDurations (${label}):`);
for (const item of [...times].sort((a, b) => b.seconds - a.seconds)) {
    console.log(`  ${String(item.seconds.toFixed(1)).padStart(7)} s  ${item.script}${item.ok ? '' : '  FAILED'}`);
}
console.log(`  ${String(((Date.now() - started) / 1000).toFixed(1)).padStart(7)} s  total`);
if (timingsFile) writeFileSync(timingsFile, `${JSON.stringify(times, null, 2)}\n`);
if (failed.length) {
    console.error(`\nFailed: ${failed.join(', ')}`);
    process.exit(1);
}
console.log(`\nAll ${times.length} browser checks of ${label} passed.`);
