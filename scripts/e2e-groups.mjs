// The browser checks, in the groups CI runs in parallel.
//
// Every `e2e:*` script of package.json is listed here once, with the seconds
// it took on a CI runner (`npm run test:e2e-groups` fails for a check that is
// missing, listed twice or listed without its seconds): a check that is in no
// group would never run in CI. `npm run e2e` runs them all, one group after
// the other; `npm run e2e:group -- 2` runs one group, as the workflow's job
// "Browser checks (2/8)" does.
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
// minutes on 2026-12-20 (run 50616286805 on main), the slowest job setting
// the pace of CI at half an hour. The seconds below are from that run, each
// group's "Durations" table; 4151 s in all. Eight groups of about 520 s each
// finish in some 9 minutes, plus a minute to set the job up. More groups gain
// little: `e2e:analysis-responsive` alone takes 431 s. To re-measure, read
// the "Durations" tables at the end of the eight jobs' logs.
//
// `e2e:view-undo` and `e2e:view-undo-modes` were scripts of package.json that
// the old `e2e` chain never ran; they pass, and are in a group now.

/** How many jobs CI runs the browser checks in (the matrix of ci.yml). */
export const E2E_GROUP_COUNT = 8;

const SECONDS = [
    ['e2e:analysis-responsive', 431],
    ['e2e:guide', 323],
    ['e2e:create-data-share', 194],
    ['e2e:analysis-timezone', 186],
    ['e2e:3d-view-gestures', 180],
    ['e2e:compact-layout', 179],
    ['e2e:gridded-netcdf', 144],
    ['e2e:create-data', 125],
    ['e2e:compact-tools', 120],
    ['e2e:python-plot', 93],
    ['e2e:ai-commands', 68],
    ['e2e:compact-derived', 67],
    ['e2e:analysis-cancel', 63],
    ['e2e:python-editor', 63],
    ['e2e:lazy-data-tools', 62],
    ['e2e:python-load', 61],
    ['e2e:range-cursor', 57],
    ['e2e:fit-visible-traces', 56],
    ['e2e:lazy-disk-results', 52],
    ['e2e:lazy-mat', 51],
    ['e2e:python-panel', 47],
    ['e2e:view-undo-modes', 47],
    ['e2e:ai-extras', 44],
    ['e2e:ai-chat', 38],
    ['e2e:cursor-timezone', 38],
    ['e2e:full-load-fallback', 38],
    ['e2e:nan-gaps', 38],
    ['e2e:version-check', 37],
    ['e2e:csv-robust-parsing', 36],
    ['e2e:analysis-gallery', 35],
    ['e2e:ai-analyses', 34],
    ['e2e:ai-data-tools', 31],
    ['e2e:lazy-repeated-marks', 29],
    ['e2e:button-press', 28],
    ['e2e:lazy-fit-worker', 28],
    ['e2e:curve-fit', 27],
    ['e2e:lazy-sample-markers', 27],
    ['e2e:repeated-marks', 27],
    ['e2e:3d-display-pinch', 26],
    ['e2e:damped-sine-fit', 26],
    ['e2e:log-axes', 26],
    ['e2e:ai-file-variables', 25],
    ['e2e:lazy-heatmap-profile', 25],
    ['e2e:ai-plot-view', 24],
    ['e2e:compact-audio', 24],
    ['e2e:outliers-manual', 24],
    ['e2e:python-engine', 23],
    ['e2e:analysis-cancel-memory', 22],
    ['e2e:load-batch-errors', 22],
    ['e2e:workspace-tabs', 22],
    ['e2e:ai-analysis-view', 21],
    ['e2e:ai-view', 21],
    ['e2e:legend-trace-style', 21],
    ['e2e:ai-map', 20],
    ['e2e:analysis-range-mode', 20],
    ['e2e:y2-empty-axis', 20],
    ['e2e:data-tool-gallery', 19],
    ['e2e:feedback-send', 19],
    ['e2e:lazy-project-view', 19],
    ['e2e:python-pip', 19],
    ['e2e:wav-export', 18],
    ['e2e:audio-window', 17],
    ['e2e:live-update', 17],
    ['e2e:ai-dashboard-anim', 16],
    ['e2e:language-preference', 15],
    ['e2e:lazy-histogram', 15],
    ['e2e:lazy-netcdf', 15],
    ['e2e:legend-toggle', 15],
    ['e2e:parquet-offline', 15],
    ['e2e:view-undo', 15],
    ['e2e:calendar-tick-seconds', 14],
    ['e2e:interarrival-preview', 14],
    ['e2e:python-network', 14],
    ['e2e:trend', 14],
    ['e2e:ai-files', 13],
    ['e2e:calendar-periods', 13],
    ['e2e:lazy-fft-responsive', 13],
    ['e2e:ai-options', 12],
    ['e2e:cursor-stairs', 12],
    ['e2e:stacked-fit-y', 12],
    ['e2e:hover-readout', 11],
    ['e2e:sample-markers', 11],
    ['e2e:zoom-block-index', 11],
    ['e2e:ai-layout', 10],
    ['e2e:ai-voice', 10],
    ['e2e:dashboard', 10],
    ['e2e:pending-cancel-copy', 10],
    ['e2e:state-band', 10],
    ['e2e:heatmap-rows', 9],
    ['e2e:csv-folders', 8],
    ['e2e:file-transform-red', 8],
    ['e2e:collapse-plot', 7],
    ['e2e:formula-drag-name', 7],
    ['e2e:formula-editor', 7],
    ['e2e:help-popover-scroll', 7],
    ['e2e:plot-type-gallery', 7],
    ['e2e:portable-file', 7],
    ['e2e:numeric-only', 6],
    ['e2e:time-axis-summary-units', 6],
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
