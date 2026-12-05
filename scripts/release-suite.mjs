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
// they took on 2026-12-05. They are started before the rest so that no worker
// picks one up at the end of a run: in simulation, alphabetical order finished
// in 243 s against 203 s for these first, and the measured run came out at
// 230 s. The numbers are a scheduling hint, so one that is out of date costs a
// little wall clock and nothing else. To re-measure:
// `npm run test:release -- --timings=times.json --concurrency=1`.
// scripts/test-release-runner.mjs fails for a name here that is not a `test:*`
// script, so a renamed script cannot leave a stale entry behind.
export const HEAVY_SECONDS = [
    ['test:interarrival', 119],
    ['test:lazy-window-tools', 111],
    ['test:formula-sql', 81],
    ['test:csv-duckdb-parity', 78],
    ['test:window-chunks', 56],
    ['test:lazy-heatmap-profile', 45],
    ['test:fetch-duckdb-extensions', 36],
    ['test:lazy-sink-tools', 34],
    ['test:lazy-curve-fit', 27],
    ['test:lazy-data-tools', 27],
    ['test:lazy-fft', 25],
    ['test:column-stream', 23],
    ['test:lazy-integral', 18],
    ['test:lazy-live-continuation', 17],
    ['test:lazy-filter', 14],
    ['test:matlab', 13],
    ['test:damped-sine-fit', 12],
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

// How to run one script. A plain `node <file>` is spawned directly, which is
// what all of them are and what saves npm's 0.37 s a script; anything else —
// a flag, a variable, a pipe, two commands — keeps the `npm run` path, the
// only one that gives it a shell, npm's environment and its pre/post hooks.
export function commandFor(name, body) {
    const direct = /^node\s+(\S+)$/.exec(body.trim());
    if (direct) return { kind: 'direct', args: [direct[1]], file: direct[1] };
    return { kind: 'npm', args: ['run', name] };
}
