// The browser checks, in the groups CI runs in parallel.
//
// Every `e2e:*` script of package.json is listed here once, with the seconds
// it took on a CI runner (`npm run test:e2e-groups` fails for a check that is
// missing, listed twice or listed without its seconds): a check that is in no
// group would never run in CI. `npm run e2e` runs them all, one group after
// the other; `npm run e2e:group -- 2` runs one group, as the workflow's job
// "Browser checks (2/12)" does.
//
// The groups are not written by hand: the checks are dealt out to
// E2E_GROUP_COUNT groups, longest first, each to the group with the smallest
// total so far, so the jobs take about the same time. A new check is added to
// SECONDS with the seconds it takes (on CI if you have the number; on your
// machine otherwise, times 1.2) and lands in a group by itself. Adding one can
// move other checks to another group: that is fine, the order of the checks
// and the group each is in are free.
//
// History: three hand-balanced groups from 2026-11-29 took 21, 19 and 29
// minutes on 2026-12-20, the slowest job setting the pace of CI at half an
// hour. Dealt out to eight groups (#551), a run took 10-11 minutes, held up by
// `e2e:analysis-responsive` alone at about 7 of them. That check is now two,
// one for each mode of loading (`-lazy`, `-eager`), and the groups are
// twelve: about 345 s each, plus a minute to set the job up. More groups gain
// little: `e2e:guide` alone takes 316 s. The seconds below are from run
// 50734214112 on main (2026-12-21), each group's "Durations" table, 4102 s in
// all; the two halves of the responsiveness check from the times its log
// gives for each session. To re-measure, read the "Durations" tables at the
// end of the jobs' logs.
//
// `e2e:view-undo` and `e2e:view-undo-modes` were scripts of package.json that
// the old `e2e` chain never ran; they pass, and are in a group now.

/** How many jobs CI runs the browser checks in (the matrix of ci.yml). */
export const E2E_GROUP_COUNT = 12;

const SECONDS = [
    ['e2e:guide', 350],
    ['e2e:analysis-responsive-lazy', 215],
    ['e2e:compact-layout', 215],
    ['e2e:create-data-share', 202],
    ['e2e:analysis-timezone', 194],
    ['e2e:analysis-responsive-eager', 175],
    ['e2e:3d-view-gestures', 169],
    ['e2e:create-data', 128],
    ['e2e:compact-tools', 121],
    ['e2e:gridded-netcdf', 118],
    ['e2e:ai-commands', 80],
    ['e2e:compact-derived', 75],
    ['e2e:fit-visible-traces', 69],
    ['e2e:python-plot', 130],
    ['e2e:python-editor', 65],
    ['e2e:range-cursor', 59],
    ['e2e:lazy-mat', 54],
    ['e2e:mat-picker-time', 12],
    ['e2e:analysis-y-refit', 45],
    ['e2e:hdf5-open', 15],
    ['e2e:ai-mixed-time', 12],
    ['e2e:phase2d-display-view', 12],
    ['e2e:analysis-cancel', 50],
    ['e2e:state-derivative', 45],
    ['e2e:open-from-app', 140],
    ['e2e:view-undo-modes', 48],
    ['e2e:lazy-data-tools', 46],
    ['e2e:ai-chat', 45],
    ['e2e:ai-chat-dock', 15],
    ['e2e:python-panel', 50],
    ['e2e:lazy-disk-results', 43],
    ['e2e:ai-extras', 42],
    ['e2e:python-load', 42],
    ['e2e:ai-data-tools', 62],
    ['e2e:version-check', 41],
    ['e2e:full-load-fallback', 38],
    ['e2e:csv-robust-parsing', 36],
    ['e2e:ai-analyses', 46],
    ['e2e:analysis-gallery', 34],
    ['e2e:curve-fit', 34],
    ['e2e:lazy-repeated-marks', 34],
    ['e2e:lazy-heatmap-profile', 33],
    ['e2e:lazy-row-index', 20],
    ['e2e:lazy-fit-worker', 32],
    ['e2e:nan-gaps', 31],
    ['e2e:analysis-range-mode', 29],
    ['e2e:button-press', 29],
    ['e2e:repeated-marks', 28],
    ['e2e:workspace-tabs', 28],
    ['e2e:cursor-timezone', 27],
    ['e2e:damped-sine-fit', 27],
    ['e2e:log-axes', 27],
    ['e2e:ai-plot-view', 26],
    ['e2e:3d-display-pinch', 25],
    ['e2e:ai-analysis-view', 25],
    ['e2e:outliers-manual', 25],
    ['e2e:analysis-cancel-memory', 24],
    ['e2e:compact-audio', 24],
    ['e2e:lazy-project-view', 24],
    ['e2e:lazy-sample-markers', 23],
    ['e2e:python-engine', 22],
    ['e2e:ai-view', 26],
    ['e2e:feedback-send', 20],
    ['e2e:ai-file-variables', 19],
    ['e2e:audio-window', 19],
    ['e2e:load-batch-errors', 19],
    ['e2e:load-concurrent', 25],
    ['e2e:open-project-file', 30],
    ['e2e:map-tab', 30],
    ['e2e:python-pip', 27],
    ['e2e:view-undo', 18],
    ['e2e:wav-export', 18],
    ['e2e:language-preference', 17],
    ['e2e:python-network', 17],
    ['e2e:y2-empty-axis', 17],
    ['e2e:date-axis-labels', 17],
    ['e2e:ai-dashboard-anim', 16],
    ['e2e:ai-map', 16],
    ['e2e:lazy-netcdf', 16],
    ['e2e:legend-trace-style', 16],
    ['e2e:parquet-offline', 16],
    ['e2e:ai-options', 15],
    ['e2e:legend-toggle', 15],
    ['e2e:trend', 15],
    ['e2e:data-tool-gallery', 14],
    ['e2e:interarrival-preview', 14],
    ['e2e:live-update', 14],
    ['e2e:sample-markers', 14],
    ['e2e:ai-files', 13],
    ['e2e:calendar-periods', 13],
    ['e2e:calendar-tick-seconds', 13],
    ['e2e:lazy-fft-responsive', 13],
    ['e2e:hover-readout', 12],
    ['e2e:lazy-histogram', 20],
    ['e2e:ai-voice', 11],
    ['e2e:cursor-stairs', 11],
    ['e2e:dashboard', 11],
    ['e2e:file-transform-red', 11],
    ['e2e:zoom-block-index', 11],
    ['e2e:formula-editor', 10],
    ['e2e:stacked-fit-y', 10],
    ['e2e:state-band', 10],
    ['e2e:ai-layout', 9],
    ['e2e:collapse-plot', 9],
    ['e2e:heatmap-rows', 9],
    ['e2e:pending-cancel-copy', 9],
    ['e2e:time-axis-summary-units', 9],
    ['e2e:formula-drag-name', 8],
    ['e2e:portable-file', 8],
    ['e2e:help-popover-scroll', 7],
    ['e2e:numeric-only', 7],
    ['e2e:plot-type-gallery', 7],
    ['e2e:csv-folders', 6],
    ['e2e:navigation-log', 5],
];

/** Deal the checks out: longest first, each to the group with the least time
 *  so far (the first such group on a tie), so the result is the same on every
 *  machine. Inside a group the checks run in the order they are dealt. */
export function dealE2eGroups(entries, count) {
    const sorted = [...entries].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const groups = Array.from({ length: count }, () => []);
    const totals = new Array(count).fill(0);
    for (const [script, seconds] of sorted) {
        const index = totals.indexOf(Math.min(...totals));
        groups[index].push([script, seconds]);
        totals[index] += seconds;
    }
    return groups;
}

const GROUPS = dealE2eGroups(SECONDS, E2E_GROUP_COUNT);

/** Every check with its seconds, as listed. */
export const E2E_ENTRIES = SECONDS.map(([script, seconds]) => [script, seconds]);
/** The checks of each group, in the order they run. */
export const E2E_GROUPS = GROUPS.map(group => group.map(([script]) => script));
/** The seconds each check took when last measured. */
export const E2E_SECONDS = Object.fromEntries(SECONDS);
/** What each group takes, in seconds. */
export const E2E_GROUP_SECONDS = GROUPS.map(group => group.reduce((sum, [, seconds]) => sum + seconds, 0));
