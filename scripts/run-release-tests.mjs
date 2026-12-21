// Run the offline unit suite: every `test:*` script of package.json.
//
//   npm run test:release                        every script, 4 at a time
//   npm run test:release -- --concurrency=1     one at a time (what CI did before)
//   npm run test:release -- --verbose           the output of the scripts that pass too
//   npm run test:release -- --timings=times.json
//                                               how long each took, to re-measure
//                                               HEAVY_SECONDS
//   npm run test:release -- --shard=1/2         the scripts of one of CI's jobs
//                                               (see shardTests)
//
// A script that is in package.json as `test:*` is in this suite: that is its
// one registration, and nothing else has to be edited to add a test. What the
// suite is and in what order it runs is in scripts/release-suite.mjs;
// scripts/test-release-runner.mjs checks it.
//
// Three things this runner does that the `&&`-style loop before it did not:
//
// 1. It spawns the script's file with `node` instead of going through
//    `npm run`. Every `test:*` body is literally `node scripts/X.mjs`, and
//    npm added 0.37 s to each (0.553 s against 0.183 s for the same script,
//    measured on 2026-12-05): about 1.6 minutes over the suite, spent
//    starting npm. A body that is anything else still goes through `npm run`
//    (`commandFor`), so a future script that needs a shell or a variable is
//    not run wrongly.
//
// 2. It runs four at once. 811 s one at a time, 230 s as it stands, for the
//    same pass/fail set — see DEFAULT_CONCURRENCY for the measurement and why
//    more workers do not help.
//
// 3. It runs every script even after one fails, and reports them together.
//    Stopping at the first failure gave one failure per run, and a run is
//    minutes long; worse, the order was alphabetical, so a script failing
//    early (a missing native module, say) hid the 200-odd after it.
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_CONCURRENCY,
    ROOT,
    commandFor,
    discoverTests,
    orderTests,
    shardTests,
} from './release-suite.mjs';

const args = process.argv.slice(2);
const asked = args.find(arg => arg.startsWith('--concurrency='))?.slice('--concurrency='.length);
const verbose = args.includes('--verbose');
const timingsFile = args.find(arg => arg.startsWith('--timings='))?.slice('--timings='.length);
const shardArg = args.find(arg => arg.startsWith('--shard='))?.slice('--shard='.length);
const shard = shardArg === undefined ? null : /^(\d+)\/(\d+)$/.exec(shardArg);
if ((asked !== undefined && !(Number.isInteger(Number(asked)) && Number(asked) >= 1))
    || (shardArg !== undefined && !(shard && Number(shard[1]) >= 1 && Number(shard[1]) <= Number(shard[2])))) {
    console.error(`Usage: npm run test:release -- [--concurrency=<1 or more>] [--verbose] [--timings=file.json] [--shard=<k>/<n>]`);
    process.exit(2);
}

const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'));
const names = shard
    ? shardTests(discoverTests(pkg.scripts), Number(shard[1]), Number(shard[2]))
    : orderTests(discoverTests(pkg.scripts));
const suiteLabel = shard ? `, shard ${shard[1]} of ${shard[2]}` : '';
const commands = new Map(names.map(name => [name, commandFor(name, pkg.scripts[name])]));
const cwd = fileURLToPath(ROOT);

// Fail before running anything rather than halfway through: a `test:*` entry
// that names a file nobody added would otherwise look like a failing test.
const missing = names
    .filter(name => commands.get(name).kind === 'direct')
    .filter(name => !existsSync(new URL(commands.get(name).file, ROOT)));
if (missing.length) {
    console.error(`These test:* scripts name files that do not exist: ${missing.join(', ')}`);
    process.exit(2);
}
// npm is only needed for a body that keeps the npm path; the suite as it
// stands has none, so it also runs as `node scripts/run-release-tests.mjs`.
if (names.some(name => commands.get(name).kind === 'npm') && !process.env.npm_execpath) {
    console.error('npm_execpath is unavailable and some test:* script needs it; run this suite through npm run test:release');
    process.exit(2);
}

function runOne(command) {
    return new Promise(resolve => {
        const started = Date.now();
        const argv = command.kind === 'direct'
            ? command.args
            : [process.env.npm_execpath, ...command.args];
        const child = spawn(process.execPath, argv, {
            cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false,
        });
        // Captured, not inherited: with four running at once, interleaved
        // output cannot be read. Each script's own output is printed whole,
        // under its own header, when it ends.
        let output = '';
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { output += chunk; });
        child.on('error', error => resolve({ ok: false, output: String(error), seconds: 0 }));
        child.on('close', status => resolve({
            ok: status === 0,
            output,
            seconds: Math.round((Date.now() - started) / 100) / 10,
        }));
    });
}

const concurrency = Math.max(1, Math.min(Number(asked) || DEFAULT_CONCURRENCY, names.length));
console.log(`Release test suite${suiteLabel}: ${names.length} scripts, ${concurrency} at a time`);
const times = [];
const failed = [];
const started = Date.now();
let next = 0;

async function worker() {
    while (next < names.length) {
        const name = names[next++];
        const result = await runOne(commands.get(name));
        times.push({ script: name, seconds: result.seconds, ok: result.ok });
        if (result.ok) {
            console.log(`----- ${name}: passed in ${result.seconds} s`);
            if (verbose && result.output.trim()) console.log(result.output.trimEnd());
        } else {
            failed.push(name);
            console.log(`\n===== ${name}: FAILED in ${result.seconds} s =====`);
            console.log(result.output.trimEnd());
            console.log(`===== end of ${name} =====\n`);
        }
    }
}

await Promise.all(Array.from({ length: concurrency }, worker));

// Slowest first: the numbers HEAVY_SECONDS is built from.
console.log('\nDurations, slowest first:');
for (const item of [...times].sort((a, b) => b.seconds - a.seconds).slice(0, 20)) {
    console.log(`  ${String(item.seconds.toFixed(1)).padStart(7)} s  ${item.script}${item.ok ? '' : '  FAILED'}`);
}
const work = times.reduce((sum, item) => sum + item.seconds, 0);
console.log(`  ${String(((Date.now() - started) / 1000).toFixed(1)).padStart(7)} s  total (${work.toFixed(1)} s of work)`);
if (timingsFile) writeFileSync(timingsFile, `${JSON.stringify(times, null, 2)}\n`);

if (failed.length) {
    console.error(`\n${failed.length} of ${names.length} release tests FAILED:`);
    for (const name of [...failed].sort((a, b) => a.localeCompare(b))) console.error(`  ${name}`);
    process.exit(1);
}
console.log(`\nAll ${names.length} release tests${suiteLabel} passed.`);
