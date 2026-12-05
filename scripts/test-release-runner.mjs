// The release suite's own invariants.
//
// scripts/run-release-tests.mjs discovers the suite from package.json and
// spawns each script's file with `node` instead of going through `npm run`.
// That is only safe while the bodies it shortcuts really are a plain
// `node <file>`, and the fast path is silent about the ones it is not, so the
// split is checked here, along with the scheduling list that cannot be
// allowed to name a script that no longer exists.
//
//   node scripts/test-release-runner.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
    DEFAULT_CONCURRENCY,
    HEAVY_SECONDS,
    ROOT,
    commandFor,
    discoverTests,
    orderTests,
} from './release-suite.mjs';

const pkg = JSON.parse(await readFile(new URL('package.json', ROOT), 'utf8'));
const names = discoverTests(pkg.scripts);

// The suite must not run itself.
{
    assert.ok(pkg.scripts['test:release'], 'package.json still has a test:release script');
    assert.ok(!names.includes('test:release'), 'the runner would recurse into itself');
    assert.ok(names.length > 200, `the suite discovered only ${names.length} scripts`);
}

// Every discovered script names a file that exists, whichever way it is run.
{
    for (const name of names) {
        const command = commandFor(name, pkg.scripts[name]);
        if (command.kind !== 'direct') continue;
        assert.ok(
            existsSync(new URL(command.file, ROOT)),
            `${name} names ${command.file}, which does not exist`,
        );
    }
}

// How a body is classified. A plain `node <file>` is spawned directly; a body
// with a flag, a variable, a pipe or two commands keeps the npm path, because
// that is the only one that gives it a shell and npm's pre/post hooks.
{
    assert.deepEqual(
        commandFor('test:x', 'node scripts/test-x.mjs'),
        { kind: 'direct', args: ['scripts/test-x.mjs'], file: 'scripts/test-x.mjs' },
    );
    assert.equal(commandFor('test:x', '  node scripts/test-x.mjs  ').kind, 'direct', 'padding is ignored');
    for (const body of [
        'NODE_OPTIONS=--max-old-space-size=4096 node scripts/test-x.mjs',
        'node --expose-gc scripts/test-x.mjs',
        'node scripts/test-a.mjs && node scripts/test-b.mjs',
        'node scripts/test-x.mjs | tee out.txt',
        'npm run build && node scripts/test-x.mjs',
        'bash scripts/test-x.sh',
    ]) {
        const command = commandFor('test:x', body);
        assert.equal(command.kind, 'npm', `${body} must keep the npm path`);
        assert.deepEqual(command.args, ['run', 'test:x']);
    }
}

// The scheduling hint cannot go stale unnoticed: a renamed or removed script
// must not stay in HEAVY_SECONDS, or the heavy work drifts to the end of a run.
{
    const registered = new Set(names);
    for (const [name, seconds] of HEAVY_SECONDS) {
        assert.ok(
            registered.has(name),
            `HEAVY_SECONDS names ${name}, which is not a test:* script of package.json`,
        );
        assert.ok(seconds > 0, `${name} needs the seconds it took`);
    }
    const listed = HEAVY_SECONDS.map(([name]) => name);
    assert.equal(new Set(listed).size, listed.length, 'HEAVY_SECONDS repeats a script');
    const sorted = [...HEAVY_SECONDS].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    assert.deepEqual(listed, sorted, 'HEAVY_SECONDS is longest-first');
}

// Ordering: the heavy ones first, every script exactly once, and a name that
// is no longer registered is simply skipped.
{
    const ordered = orderTests(names);
    assert.equal(ordered.length, names.length, 'ordering keeps every script');
    assert.deepEqual([...ordered].sort(), [...names].sort(), 'ordering invents nothing');
    const heavyPresent = HEAVY_SECONDS.map(([name]) => name).filter(name => names.includes(name));
    assert.deepEqual(ordered.slice(0, heavyPresent.length), heavyPresent, 'the heavy scripts start first');

    assert.deepEqual(orderTests(['test:b', 'test:a']), ['test:b', 'test:a'], 'an unlisted set keeps its order');
    assert.deepEqual(
        orderTests(['test:a', 'test:interarrival', 'test:b']),
        ['test:interarrival', 'test:a', 'test:b'],
        'a listed script moves to the front',
    );
}

// How many run at once by default.
{
    assert.ok(
        Number.isInteger(DEFAULT_CONCURRENCY) && DEFAULT_CONCURRENCY >= 1,
        'DEFAULT_CONCURRENCY is a whole number of workers',
    );
}

// The runner must not be guarded by an "am I the main module?" test. One that
// answered wrongly — a path compared differently on Windows, a symlinked
// checkout — would make `npm run test:release` exit 0 without running a
// single script, and CI would be green having checked nothing. The helpers it
// needs live in release-suite.mjs instead, so there is nothing to guard.
{
    const runner = await readFile(new URL('scripts/run-release-tests.mjs', ROOT), 'utf8');
    assert.ok(
        runner.includes("from './release-suite.mjs'"),
        'the runner takes the suite from release-suite.mjs',
    );
    for (const pattern of [/import\.meta\.url\s*===/, /===\s*process\.argv\[1\]/, /realpath\w*\(\s*process\.argv\[1\]/]) {
        assert.ok(
            !pattern.test(runner),
            `run-release-tests.mjs must run unconditionally; it matches ${pattern}`,
        );
    }
}

console.log('release suite: discovery, body classification, heavy list, ordering and the runner are consistent.');
