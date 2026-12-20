// The browser checks, in the groups CI runs in parallel.
//
// Every `e2e:*` script of package.json is in exactly one group
// (`npm run test:e2e-groups` fails otherwise): a check that is in no group
// would never run in CI. `npm run e2e` runs them all, one group after the
// other; `npm run e2e:group -- 2` runs one group, as the workflow's job
// "Browser checks (2/3)" does.
//
// Each check is listed with the seconds it took when last measured, and the
// groups are balanced on them so that the three jobs take about the same
// time (the guard test fails when their totals drift apart by more than a
// quarter). Measured on 2026-11-29 with
// `npm run e2e:group -- all --keep-going --timings=times.json` — one machine,
// one check after the other: 44.7 min in all, where the single CI job of that
// day took 52.3 min for the same checks less two, so a CI runner is about 1.2
// times slower: about 18 minutes a group there.
//
// A new check goes in the group with the smallest total, with the seconds it
// takes on your machine. To rebalance, measure again and move checks between
// groups: the order inside a group is free.
//
// `e2e:view-undo` and `e2e:view-undo-modes` were scripts of package.json that
// the old `e2e` chain never ran; they pass, and are in a group now.

const GROUPS = [
    [
        ['e2e:ai-file-variables', 30],
        ['e2e:ai-extras', 45],
        ['e2e:ai-map', 35],
        ['e2e:feedback-send', 16],
        ['e2e:cursor-timezone', 26],
        ['e2e:lazy-sample-markers', 20],
        ['e2e:cursor-stairs', 8],
        ['e2e:nan-gaps', 22],
        ['e2e:hover-readout', 9],
        ['e2e:stacked-fit-y', 10],
        ['e2e:y2-empty-axis', 12],
        ['e2e:lazy-data-tools', 41],
        ['e2e:data-tool-gallery', 13],
        ['e2e:analysis-gallery', 30],
        ['e2e:lazy-mat', 36],
        ['e2e:analysis-responsive', 372],
        ['e2e:analysis-cancel', 54],
        ['e2e:python-load', 55],
        ['e2e:python-editor', 30],
        ['e2e:lazy-histogram', 11],
        ['e2e:lazy-disk-results', 28],
        ['e2e:parquet-offline', 14],
        ['e2e:full-load-fallback', 25],
        ['e2e:legend-trace-style', 16],
        ['e2e:csv-folders', 6],
        ['e2e:gridded-netcdf', 119],
        ['e2e:live-update', 12],
        ['e2e:pending-cancel-copy', 7],
        ['e2e:outliers-manual', 12],
        ['e2e:load-batch-errors', 12],
        ['e2e:damped-sine-fit', 25],
        // From group 2 on 2026-12-20: on CI it took 1750 s of its 30-minute
        // limit (the guide 416 s, create-data-share 196 s) and was cut off,
        // where this group took 1110 s.
        ['e2e:create-data-share', 75],
        ['e2e:python-plot', 50],
    ],
    [
        ['e2e:navigation-log', 6],
        ['e2e:calendar-tick-seconds', 12],
        ['e2e:sample-markers', 12],
        ['e2e:lazy-repeated-marks', 30],
        ['e2e:repeated-marks', 25],
        ['e2e:collapse-plot', 8],
        ['e2e:log-axes', 29],
        ['e2e:analysis-cancel-memory', 24],
        ['e2e:trend', 20],
        ['e2e:plot-type-gallery', 8],
        ['e2e:lazy-fft-responsive', 15],
        ['e2e:heatmap-rows', 9],
        ['e2e:compact-layout', 148],
        ['e2e:audio-window', 17],
        ['e2e:legend-toggle', 14],
        ['e2e:compact-derived', 67],
        ['e2e:time-axis-summary-units', 7],
        ['e2e:create-data', 79],
        ['e2e:csv-robust-parsing', 36],
        ['e2e:workspace-tabs', 27],
        ['e2e:calendar-periods', 13],
        ['e2e:guide', 240],
        ['e2e:view-undo-modes', 48],
        ['e2e:ai-commands', 60],
        ['e2e:ai-voice', 30],
        ['e2e:ai-analyses', 40],
        ['e2e:python-network', 30],
    ],
    [
        ['e2e:version-check', 39],
        ['e2e:file-transform-red', 6],
        ['e2e:ai-files', 25],
        ['e2e:ai-data-tools', 30],
        ['e2e:ai-view', 30],
        ['e2e:ai-chat', 25],
        ['e2e:ai-layout', 20],
        ['e2e:ai-options', 20],
        ['e2e:ai-plot-view', 25],
        ['e2e:ai-dashboard-anim', 20],
        ['e2e:ai-analysis-view', 25],
        ['e2e:formula-drag-name', 6],
        ['e2e:help-popover-scroll', 8],
        ['e2e:language-preference', 12],
        ['e2e:analysis-timezone', 187],
        ['e2e:zoom-block-index', 12],
        ['e2e:3d-display-pinch', 27],
        ['e2e:3d-view-gestures', 177],
        ['e2e:interarrival-preview', 13],
        ['e2e:analysis-range-mode', 25],
        ['e2e:lazy-fit-worker', 29],
        ['e2e:lazy-netcdf', 15],
        ['e2e:lazy-project-view', 21],
        ['e2e:curve-fit', 31],
        ['e2e:range-cursor', 58],
        ['e2e:lazy-heatmap-profile', 25],
        ['e2e:compact-audio', 23],
        ['e2e:wav-export', 19],
        ['e2e:button-press', 30],
        ['e2e:compact-tools', 126],
        ['e2e:formula-editor', 8],
        ['e2e:numeric-only', 6],
        ['e2e:portable-file', 7],
        ['e2e:dashboard', 10],
        ['e2e:state-band', 10],
        ['e2e:view-undo', 14],
        ['e2e:fit-visible-traces', 25],
        ['e2e:python-engine', 28],
        ['e2e:python-panel', 35],
        ['e2e:python-pip', 20],
    ],
];

/** The checks of each group, in the order they run. */
export const E2E_GROUPS = GROUPS.map(group => group.map(([script]) => script));
/** The seconds each check took when last measured. */
export const E2E_SECONDS = Object.fromEntries(GROUPS.flat());
/** What each group took, in seconds. */
export const E2E_GROUP_SECONDS = GROUPS.map(group => group.reduce((sum, [, seconds]) => sum + seconds, 0));
