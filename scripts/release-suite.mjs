// What the offline unit suite is, and in what order it runs.
//
// The data and the pure functions live here; scripts/run-release-tests.mjs is
// the runner that uses them, and scripts/test-release-runner.mjs checks them —
// the same split as scripts/e2e-groups.mjs and scripts/run-e2e-group.mjs. The
// runner is kept free of anything importable so that it has no "am I the main
// module?" test: such a test that answered wrongly would make the suite exit
// 0 without running a single script, and CI would be green having checked
// nothing.
export const ROOT = new URL('..', import.meta.url);

// The scripts that take more than ten seconds, longest first, with the seconds
// they took. They are started before the rest so that no worker picks one up
// at the end of a run: in simulation, alphabetical order finished in 243 s
// against 203 s for these first, and the measured run came out at 230 s. They
// also deal the suite out to CI's jobs (`shardTests`), every script not
// listed counting as one second. The numbers are a scheduling hint, so one
// that is out of date costs a little wall clock and nothing else.
// The first twenty are from a CI runner, the "Durations" table of the tests
// job of run 50734214112 on main (2026-12-21: 1550 s of work, 433 s four at a
// time); the last two from a machine on 2026-12-05. To re-measure:
// `npm run test:release -- --timings=times.json --concurrency=1`.
// scripts/test-release-runner.mjs fails for a name here that is not a `test:*`
// script, so a renamed script cannot leave a stale entry behind.
export const HEAVY_SECONDS = [
    ['test:csv-duckdb-parity', 183],
    ['test:formula-sql', 153],
    ['test:interarrival', 148],
    ['test:lazy-window-tools', 143],
    ['test:temporal-profile-lazy', 70],
    ['test:lazy-heatmap-profile', 66],
    ['test:ai-mcp-server', 61],
    ['test:window-chunks', 55],
    ['test:lazy-curve-fit', 52],
    ['test:lazy-data-tools', 47],
    ['test:lazy-sink-tools', 42],
    ['test:fetch-duckdb-extensions', 40],
    ['test:lazy-fft', 37],
    ['test:lazy-integral', 36],
    ['test:python-engine', 27],
    ['test:column-stream', 25],
    ['test:damped-sine-fit', 24],
    ['test:lazy-filter', 24],
    ['test:lazy-live-continuation', 22],
    ['test:matlab', 21],
    ['test:fit-passes', 12],
    ['test:lazy-datasets', 10],
];

// How many scripts run at once by default. Measured on 2026-12-05 on a 4-CPU
// machine: the suite took 811 s one at a time and 270 s four at a time, for
// the same pass/fail set. Eight at a time bought 6 s more and nothing beyond
// it, because `test:interarrival` alone takes about two minutes — no number of
// workers takes the suite below its slowest script. Four for that reason, and
// because the DuckDB-WASM scripts slow each other down (1.7x for the worst of
// them) once the machine is oversubscribed.
export const DEFAULT_CONCURRENCY = 4;

// Every `test:*` script except the suite's own entry, which would recurse.
export function discoverTests(scripts) {
    return Object.keys(scripts)
        .filter(name => name.startsWith('test:') && name !== 'test:release')
        .sort((a, b) => a.localeCompare(b));
}

// The heavy ones first, then the rest as they came (alphabetical).
export function orderTests(names) {
    const heavy = HEAVY_SECONDS.map(([name]) => name).filter(name => names.includes(name));
    const heavySet = new Set(heavy);
    return [...heavy, ...names.filter(name => !heavySet.has(name))];
}

// How many jobs CI runs the suite in (the matrix of ci.yml, which
// scripts/test-release-runner.mjs checks). Four at a time on one runner the
// suite took 433 s on 2026-12-21, longer than all but the slowest group of
// browser checks; in two jobs each takes about half, the floor being
// `test:csv-duckdb-parity` alone at some three minutes.
export const TEST_SHARD_COUNT = 2;

// The scripts of shard `index` (1…count): dealt out longest first, each to the
// shard with the least time so far (the first on a tie), on HEAVY_SECONDS and
// one second for a script not listed. Every script is in exactly one shard,
// whatever `count`, and the result depends only on the names. Inside a shard
// the scripts keep `orderTests`' order, the heavy ones first.
export function shardTests(names, index, count) {
    if (!(Number.isInteger(count) && count >= 1 && Number.isInteger(index) && index >= 1 && index <= count)) {
        throw new Error(`no shard ${index} of ${count}`);
    }
    const seconds = new Map(HEAVY_SECONDS);
    const ordered = orderTests([...names].sort((a, b) => a.localeCompare(b)));
    const byLength = [...ordered].sort((a, b) => (seconds.get(b) ?? 1) - (seconds.get(a) ?? 1));
    const totals = new Array(count).fill(0);
    const shardOf = new Map();
    for (const name of byLength) {
        const shard = totals.indexOf(Math.min(...totals));
        shardOf.set(name, shard);
        totals[shard] += seconds.get(name) ?? 1;
    }
    return ordered.filter(name => shardOf.get(name) === index - 1);
}

// How to run one script. A plain `node <file>` is spawned directly, which is
// what all of them are and what saves npm's 0.37 s a script; anything else —
// a flag, a variable, a pipe, two commands — keeps the `npm run` path, the
// only one that gives it a shell, npm's environment and its pre/post hooks.
export function commandFor(name, body) {
    const direct = /^node\s+(\S+)$/.exec(body.trim());
    if (direct) return { kind: 'direct', args: [direct[1]], file: direct[1] };
    return { kind: 'npm', args: ['run', name] };
}
