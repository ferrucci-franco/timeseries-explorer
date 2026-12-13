import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
    estimateFftDurationMs,
    FFT_AUTO_SLOW_MS,
    FFT_AUTO_TARGET_POINTS,
    selectFftRange,
} from '../src/utils/fft.js';
import translations from '../src/i18n/translations.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// Range extraction from a huge monotonic signal must be logarithmic. These
// virtual arrays make a linear implementation impractical while recording the
// number of indexed reads performed by the binary-search path.
let timeReads = 0;
const length = 100_000_000;
const virtualTimes = new Proxy({
    length,
    slice: (start, end) => ({ start, end, length: end - start }),
}, {
    get(target, key) {
        if (key in target) return target[key];
        const index = Number(key);
        if (Number.isInteger(index)) {
            timeReads++;
            return index * 0.01;
        }
        return undefined;
    },
});
const virtualValues = {
    length,
    slice: (start, end) => ({ start, end, length: end - start }),
};
const selected = selectFftRange(virtualTimes, virtualValues, [1234.5, 1235.5]);
assert.equal(selected.times.length, 101);
assert.equal(selected.values.length, 101);
assert.ok(timeReads < 200, `binary selection should not scan the signal (${timeReads} reads)`);
assert.ok(estimateFftDurationMs(length, 1) > FFT_AUTO_SLOW_MS);

const fft = read('src/plots/methods/fft-methods.js');
assert.match(fft, /setTimeout\(async \(\) => \{\s*await this\._prepareFftAutoRange/s);
assert.match(fft, /const run = async \(\) => \{[\s\S]*await this\._prepareFftAutoRange[\s\S]*this\._refreshFftSpectrumPlot/);
assert.match(fft, /if \(adjusted\) \{[\s\S]*_updateFftSelectionShapes[\s\S]*_refreshFftWindowedOverlayIfNeeded/);
assert.match(fft, /const needsInitialLimit = estimatedMs > FFT_AUTO_SLOW_MS/);
assert.match(fft, /_setFftStatus\(plot, i18n\.t\('fftCalculating'\), 'loading'\)/);
assert.match(fft, /await new Promise\(resolve => setTimeout\(resolve, 0\)\)/);
assert.match(fft, /FFT_AUTO_TARGET_POINTS \/ state\.zeroPaddingFactor/);
assert.match(fft, /_buildFftTimeTraces\(plot\), this\._buildFftTimeLayout\(plot, fullTimeRange\)/);
const cleanBlock = fft.match(/const blockIsClean = start => \{[\s\S]*?\n    \};/)?.[0] || '';
assert.ok(cleanBlock, 'FFT clean-block validator exists');
assert.doesNotMatch(cleanBlock, /await|setTimeout/, 'first bounded FFT block is validated without timer delays');
assert.match(fft, /state\.autoRangeLimited = true/);
assert.match(fft, /_dismissFftAutoRangeWarning[\s\S]*state\.autoRangeLimited = false[\s\S]*state\.autoRangeWarning = null/);
assert.match(fft, /options\.initial !== true[\s\S]*_fftPreflightTooLarge[\s\S]*return false/);
assert.match(fft, /selectedCount > 200000[\s\S]*selectFftRange\(times, values, range\)/);

// Initial entry gets a bounded clean block. Manual ranges remain untouched
// unless their NFFT exceeds the real platform limit.
{
    const start = fft.indexOf('proto._prepareFftAutoRange = async function');
    const end = fft.indexOf('\nproto.', start + 1);
    assert.ok(start >= 0 && end > start, 'FFT preflight method can be isolated');
    const preflightProto = {};
    vm.runInNewContext(fft.slice(start, end), {
        proto: preflightProto,
        estimateFftDurationMs,
        nextPowerOfTwo: value => 2 ** Math.ceil(Math.log2(Math.max(1, Number(value)))),
        normalizeZeroPaddingFactor: value => Math.max(1, Number(value) || 1),
        FFT_AUTO_SLOW_MS,
        FFT_AUTO_TARGET_POINTS,
        ANALYSIS_AUTO_LIMIT_BUDGET_MS: 5000,
        i18n: {
            t: key => key === 'fftAutoRangeWarning'
                ? 'estimated {seconds}; selected {samples}'
                : 'estimated {seconds}; selected {samples}',
            // The counts in these messages are punctuated through i18n now.
            formatNumber: value => String(value),
        },
        setTimeout,
    });
    let preflightTimeReads = 0;
    let preflightValueReads = 0;
    const hugeLength = 20_000_000;
    const hugeTimes = new Proxy({ length: hugeLength }, {
        get(target, key) {
            if (key in target) return target[key];
            const index = Number(key);
            if (Number.isInteger(index)) {
                preflightTimeReads++;
                return index;
            }
            return undefined;
        },
    });
    const hugeValues = new Proxy({ length: hugeLength }, {
        get(target, key) {
            if (key in target) return target[key];
            const index = Number(key);
            if (Number.isInteger(index)) {
                preflightValueReads++;
                return 1;
            }
            return undefined;
        },
    });
    const state = {
        rangeFull: false,
        autoRangeLimited: false,
        x1: 0,
        x2: hugeLength - 1,
        zeroPaddingFactor: 1,
    };
    const plot = {
        mode: 'fft',
        traces: [{ fileId: 'f', varName: 'Left' }],
        _fftPreparationToken: 1,
    };
    const harness = {
        _ensureFftState: () => state,
        _isVisible: () => true,
        _getTransformedTimeDataForVariable: () => hugeTimes,
        _getTransformedVariableData: () => hugeValues,
        _activeFftRange: () => [state.x1, state.x2],
        _canUseFftWorker: () => true,
        _fftComputationMaxNfft: () => 2 ** 24,
        _fftLiveMaxNfft: () => 2 ** 22,
        _syncFftOptionsPanel() {},
    };
    const adjusted = await preflightProto._prepareFftAutoRange.call(
        harness,
        'panel',
        plot,
        1,
        { initial: true },
    );
    assert.equal(adjusted, true, 'oversized initial FFT selection is adjusted');
    assert.equal(state.x1, 0);
    assert.equal(state.x2, FFT_AUTO_TARGET_POINTS - 1);
    assert.equal(state.autoRangeLimited, true);
    assert.ok(preflightTimeReads < FFT_AUTO_TARGET_POINTS + 200,
        `preflight stays bounded (${preflightTimeReads} time reads)`);
    assert.ok(preflightValueReads <= FFT_AUTO_TARGET_POINTS,
        `preflight validates only the chosen block (${preflightValueReads} value reads)`);

    state.autoRangeLimited = false;
    state.x1 = 0;
    state.x2 = 5_000_000 - 1;
    plot._fftPreparationToken = 2;
    preflightValueReads = 0;
    const manualAdjusted = await preflightProto._prepareFftAutoRange.call(harness, 'panel', plot, 2);
    assert.equal(manualAdjusted, false, 'slow manual FFT selection is not adjusted');
    assert.equal(state.x2, 5_000_000 - 1, 'manual FFT range remains truthful');
    assert.equal(plot._fftPreflightTooLarge, null, 'manual FFT within hard limit is allowed');
    assert.equal(preflightValueReads, 0, 'manual preflight never scans values');

    state.x2 = hugeLength - 1;
    plot._fftPreparationToken = 3;
    const hardAdjusted = await preflightProto._prepareFftAutoRange.call(harness, 'panel', plot, 3);
    assert.equal(hardAdjusted, false, 'hard overflow is rejected rather than silently adjusted');
    assert.equal(state.x2, hugeLength - 1, 'hard overflow leaves the visible selection unchanged');
    assert.equal(plot._fftPreflightTooLarge.maxNfft, 2 ** 24);

    // A panel BUILT again comes here as "initial" too: the data read again, a
    // Python dataset refreshed by Run, the mode entered again. A range the
    // user set (`rangeByUser`: every range gesture notes it) is theirs — it
    // used to be cut back to the fast first block, so a Full the user had
    // asked for was undone with nobody touching the controls.
    Object.assign(state, { rangeFull: true, rangeByUser: true, autoRangeLimited: false, autoRangeWarning: null, x1: null, x2: null });
    plot._fftPreparationToken = 4;
    preflightValueReads = 0;
    hugeTimes.length = 10_000_000;
    hugeValues.length = 10_000_000;
    assert.ok(estimateFftDurationMs(10_000_000, 1) > FFT_AUTO_SLOW_MS, 'the whole signal is a slow FFT');
    const rebuilt = await preflightProto._prepareFftAutoRange.call(harness, 'panel', plot, 4, { initial: true });
    assert.equal(rebuilt, false, 'a rebuild leaves the range the user set');
    assert.deepEqual([state.rangeFull, state.autoRangeLimited, state.x1, state.x2], [true, false, null, null],
        'Full stays Full over a slow signal');
    assert.equal(state.autoRangeWarning ?? null, null, 'and no notice of a block that was not cut');
    assert.equal(plot._fftPreflightTooLarge, null, 'what fits is computed');
    assert.equal(preflightValueReads, 0, 'the signal is not scanned for a block');
    // What cannot be computed at all is still refused, as for any recompute.
    hugeTimes.length = hugeLength;
    hugeValues.length = hugeLength;
    plot._fftPreparationToken = 5;
    await preflightProto._prepareFftAutoRange.call(harness, 'panel', plot, 5, { initial: true });
    assert.equal(plot._fftPreflightTooLarge.maxNfft, 2 ** 24, 'a user range over the hard limit is still refused');
    assert.equal(state.rangeFull, true);
    // The same build over a range nobody set is still an opening: the block.
    Object.assign(state, { rangeFull: true, rangeByUser: false, autoRangeLimited: false, x1: null, x2: null });
    plot._fftPreparationToken = 6;
    hugeTimes.length = 10_000_000;
    hugeValues.length = 10_000_000;
    assert.equal(await preflightProto._prepareFftAutoRange.call(harness, 'panel', plot, 6, { initial: true }), true,
        'a range nobody set still opens on the fast block');
    assert.deepEqual([state.rangeFull, state.autoRangeLimited], [false, true]);
}

const dataMethods = read('src/plots/methods/data-methods.js');
assert.match(dataMethods, /_buildTimeLayout = function\(plot, options = \{\}\)/);
assert.match(dataMethods, /boundedTimeRange[\s\S]*options\.timeRange/);
assert.match(dataMethods, /selectedCount = selectionEnd - selectionStart/);
assert.match(dataMethods, /estimatedMs = \(selectedCount \* traceCount \* factor\)/);
assert.match(dataMethods, /state\.autoRangeLimited = true/);

// Opening an analysis panel must not scan its complete ordered time axis merely
// to determine the range-selector domain.
{
    const start = dataMethods.indexOf('proto._finiteSortedExtent = function');
    const end = dataMethods.indexOf('\n};', start + 1) + 3;
    assert.ok(start >= 0 && end > start, 'ordered time-domain helper can be isolated');
    const extentProto = {};
    vm.runInNewContext(dataMethods.slice(start, end), { proto: extentProto });
    const hugeLength = 100_000_000;
    let reads = 0;
    const makeTimes = offset => new Proxy({ length: hugeLength }, {
        get(target, key) {
            if (key in target) return target[key];
            const index = Number(key);
            if (Number.isInteger(index)) {
                reads++;
                return offset + index;
            }
            return undefined;
        },
    });
    const extent = extentProto._finiteSortedExtent([
        makeTimes(500),
        makeTimes(-1000),
    ]);
    assert.equal(extent.min, -1000);
    assert.equal(extent.max, 500 + hugeLength - 1);
    assert.ok(reads <= 8, `time-domain lookup reads endpoints only (${reads} reads)`);
}

for (const path of [
    'src/plots/methods/histogram-methods.js',
    'src/plots/methods/heatmap-methods.js',
    'src/plots/methods/temporal-profile-methods.js',
    'src/plots/methods/integral-methods.js',
    'src/plots/methods/correlation-methods.js',
    'src/plots/methods/phase2d-fit-methods.js',
]) {
    assert.match(read(path), /_finiteSortedExtent\(arrays\)/, `${path} uses constant-time time domains`);
}

// Shared non-FFT preflight clamps only the initial range. A later explicit
// user range is honored even when the estimate exceeds five seconds.
{
    const start = dataMethods.indexOf('proto._autoLimitAnalysisRange = function');
    const end = dataMethods.indexOf('\n};', start + 1) + 3;
    assert.ok(start >= 0 && end > start, 'shared analysis preflight can be isolated');
    const preflightProto = {};
    vm.runInNewContext(dataMethods.slice(start, end), {
        proto: preflightProto,
        ANALYSIS_AUTO_LIMIT_BUDGET_MS: 5000,
        i18n: {
            t: () => 'estimated {seconds}; selected {samples}',
            formatNumber: value => String(value),
        },
    });
    const hugeLength = 20_000_000;
    let timeReads = 0;
    const times = new Proxy({ length: hugeLength }, {
        get(target, key) {
            if (key in target) return target[key];
            const index = Number(key);
            if (Number.isInteger(index)) {
                timeReads++;
                return index;
            }
            return undefined;
        },
    });
    const lowerBound = (array, target) => {
        let lo = 0;
        let hi = array.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (array[mid] < target) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };
    const upperBound = (array, target) => {
        let lo = 0;
        let hi = array.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (array[mid] <= target) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    };
    const state = {
        rangeFull: false,
        autoRangeLimited: false,
        x1: 0,
        x2: hugeLength - 1,
        warnings: [],
    };
    const harness = {
        files: new Map([['audio', { data: {} }]]),
        _isVisible: () => true,
        _getTransformedTimeDataForVariable: () => times,
        _lowerBound: lowerBound,
        _upperBound: upperBound,
    };
    const adjusted = preflightProto._autoLimitAnalysisRange.call(
        harness,
        { mode: 'histogram', traces: [{ fileId: 'audio', varName: 'Left' }] },
        state,
        'histogram',
        { initial: true },
    );
    assert.equal(adjusted, true, 'initial oversized analysis range is adjusted');
    assert.equal(state.rangeFull, false);
    assert.equal(state.x1, 0);
    assert.equal(state.x2, FFT_AUTO_TARGET_POINTS - 1);
    assert.ok(timeReads < 100, `shared preflight stays logarithmic (${timeReads} reads)`);

    state.autoRangeLimited = false;
    state.x2 = hugeLength - 1;
    timeReads = 0;
    const manualAdjusted = preflightProto._autoLimitAnalysisRange.call(
        harness,
        { mode: 'histogram', traces: [{ fileId: 'audio', varName: 'Left' }] },
        state,
        'histogram',
    );
    assert.equal(manualAdjusted, false, 'manual oversized analysis range is honored');
    assert.equal(state.x2, hugeLength - 1);
    assert.equal(timeReads, 0, 'manual opt-in does not spend time in auto-limiting');

    // A panel built again ("initial" once more) over a range the user set:
    // theirs, whatever the estimate says. See the FFT's own case above.
    Object.assign(state, { rangeFull: true, rangeByUser: true, autoRangeLimited: false, x1: null, x2: null, warnings: [] });
    for (const mode of ['histogram', 'integral', 'heatmap', 'temporal-profile', 'correlation', 'phase2d']) {
        const rebuilt = preflightProto._autoLimitAnalysisRange.call(
            { ...harness, _fftTimeKind: () => 'datetime' },
            { mode, traces: [{ fileId: 'audio', varName: 'Left' }] },
            state,
            mode,
            { initial: true },
        );
        assert.equal(rebuilt, false, `${mode}: a rebuild leaves the range the user set`);
        assert.deepEqual([state.rangeFull, state.autoRangeLimited, state.x1, state.x2, state.warnings.length],
            [true, false, null, null, 0], `${mode}: Full stays Full, with no notice`);
    }
    // Nobody set it: the same build is an opening, and gets the preview.
    state.rangeByUser = false;
    assert.equal(preflightProto._autoLimitAnalysisRange.call(
        harness,
        { mode: 'histogram', traces: [{ fileId: 'audio', varName: 'Left' }] },
        state,
        'histogram',
        { initial: true },
    ), true, 'a range nobody set still opens on the preview');
    assert.deepEqual([state.rangeFull, state.autoRangeLimited], [false, true]);
}

// Every gesture that sets a range notes whose it is, in every analysis: the
// line that ends the automatic preview is followed by the one that says so.
for (const path of [
    'src/plots/methods/fft-methods.js',
    'src/plots/methods/histogram-methods.js',
    'src/plots/methods/heatmap-methods.js',
    'src/plots/methods/integral-methods.js',
    'src/plots/methods/correlation-methods.js',
    'src/plots/methods/temporal-profile-methods.js',
    'src/plots/methods/phase2d-fit-methods.js',
]) {
    const text = read(path);
    const released = [...text.matchAll(/^[ \t]*(\w+)\.autoRangeLimited = false;\r?\n(.*?)\r?$/gm)];
    assert.ok(released.length > 0, `${path} hands the range over somewhere`);
    for (const match of released) {
        // The one exception: the FFT clamping a refused range is the app's doing.
        if (/_clampFftRangeToLimit[\s\S]{0,400}$/.test(text.slice(0, match.index))) continue;
        assert.match(match[2], new RegExp(`^\\s*${match[1]}\\.rangeByUser = true;$`),
            `${path}: a range gesture notes that the range is the user's (line ${text.slice(0, match.index).split('\n').length})`);
    }
}
assert.match(dataMethods, /if \(state\.rangeByUser === true\) return false;/);
assert.match(fft, /options\.initial !== true \|\| state\.rangeByUser === true/);

const interaction = read('src/plots/methods/interaction-methods.js');
assert.match(interaction, /plot\.traces\[result\.idx\] === result\.trace/);
assert.match(interaction, /fftMode && !fftSkipGlobalGaps \? this\._fftGapInfo\(plot\) : null/);
assert.match(fft, /_fftTimePaneShapes[\s\S]*_fftShouldSkipGlobalGapScan\(plot\)[\s\S]*return this\._fftSelectionShapes\(plot\)/);
assert.match(fft, /_fftGapsOverlapAnalyzedRange[\s\S]*_fftShouldSkipGlobalGapScan\(plot\)\) return false/);
assert.match(interaction, /_timeseriesNeedsEagerDetailLoading[\s\S]*LIVE_RELAYOUT_MAX_SOURCE_POINTS/);
assert.match(interaction, /plot\?\.mode !== 'timeseries' && plot\?\.mode !== 'fft'/);
assert.match(interaction, /_runWithEagerDetailLoading[\s\S]*_yieldForDetailIndicatorPaint/);
assert.match(interaction, /plot\._eagerDetailLoadingCount = \(plot\._eagerDetailLoadingCount \|\| 0\) \+ 1/);
// A view that covers the whole FFT domain must still build from each trace's
// cached full-series overview instead of rescanning the source for a window that
// happens to hold every sample. The rule moved out of this inline block into
// _fftNormalizeBuildRange so the legend-rebuild path could share it; both halves
// are pinned here so neither can drift away from the other.
assert.match(interaction, /traceBuildRange = fftMode \? this\._fftNormalizeBuildRange\(plot, range\) : range/);
assert.match(fft, /_fftNormalizeBuildRange[\s\S]*hi >= domain\.max - tolerance\) \? null : range/);
assert.match(fft, /plot\.div\.addEventListener\('click'[\s\S]*event\.detail !== 2[\s\S]*_runWithEagerDetailLoading[\s\S]*capture: true/);
assert.match(fft, /_buildFftTimeTraces\(plot\), this\._buildFftTimeLayout\(plot, fullTimeRange\)/);
assert.match(fft, /largeFftOverview[\s\S]*_fullVisualCache\?\.visual\?\.y/);

assert.match(dataMethods, /_fullVisualCache[\s\S]*timeData[\s\S]*values[\s\S]*target/);
assert.match(dataMethods, /Object\.defineProperty\(t, '_fullVisualCache'/);

const manager = read('src/plots/plot-manager.js');
assert.match(manager, /Object\.defineProperty\(clone, '_fullVisualCache'/);
assert.match(manager, /_eagerInitialDetailDeferred[\s\S]*_yieldForDetailIndicatorPaint/);
assert.match(manager, /autoZoomAll[\s\S]*_runWithEagerDetailLoading/);
assert.match(manager, /plot\.mode === 'timeseries'[\s\S]*_installEagerTimeseriesAutoscaleGuards/);
assert.match(interaction, /_installEagerTimeseriesAutoscaleGuards[\s\S]*_runWithEagerDetailLoading/);
assert.match(interaction, /_installEagerTimeseriesAutoscaleGuards[\s\S]*addEventListener\('mousedown'[\s\S]*capture: true/);
assert.match(interaction, /_isPlotlyAutoscaleModebarTarget[\s\S]*name === 'autoscale2d' \|\| name === 'resetscale2d'/);
// Panel cancellation and the computing pill's Cancel share one stop
// (analysis-busy-methods.js), which invalidates every analysis' token.
const busy = read('src/plots/methods/analysis-busy-methods.js');
assert.match(manager, /\n    _cancelPanelAnalysis\(panelId[\s\S]*?this\._dropAnalysisRuns\(plot, reason\)/, 'panel cancellation uses the shared stop');
for (const token of [
    '_fftToken', '_histToken', '_calendarHeatmapToken',
    '_temporalProfileToken', '_integralToken', '_correlationToken',
    '_phase2dLazyToken',
]) {
    assert.ok(busy.includes(`'${token}'`), `panel cancellation invalidates ${token}`);
}

const analysisHooks = {
    histogram: 'src/plots/methods/histogram-methods.js',
    heatmap: 'src/plots/methods/heatmap-methods.js',
    'temporal-profile': 'src/plots/methods/temporal-profile-methods.js',
    integral: 'src/plots/methods/integral-methods.js',
    correlation: 'src/plots/methods/correlation-methods.js',
    phase2d: 'src/plots/methods/phase2d-fit-methods.js',
};
for (const [mode, path] of Object.entries(analysisHooks)) {
    const source = read(path);
    assert.ok(
        source.includes(`_autoLimitAnalysisRange(plot, state, '${mode}', { initial: true })`),
        `${mode} applies the shared budget on initial entry`,
    );
    assert.ok(
        source.includes(`_autoLimitAnalysisRange(plot, state, '${mode}')`),
        `${mode} respects the manual-range recompute path`,
    );
}
assert.match(read(analysisHooks.phase2d), /state\.timeSeriesHidden = false/);

for (const [language, strings] of Object.entries(translations)) {
    assert.ok(strings.fftAutoRangeWarning, `${language}: FFT auto-range warning`);
    assert.ok(strings.analysisAutoRangeWarning, `${language}: generic analysis auto-range warning`);
}

// The preflight above is exercised in a vm sandbox with `i18n` supplied as a
// global, so a module that calls i18n.t() without importing it still passes
// there and then throws a ReferenceError in the browser — mid-mutation, after
// the range has already been shortened. Check the real module graph instead.
for (const path of [
    'src/plots/methods/data-methods.js',
    ...Object.values(analysisHooks),
    'src/plots/methods/fft-methods.js',
    'src/plots/methods/interaction-methods.js',
]) {
    const source = read(path);
    if (!/(^|[^.\w])i18n\s*\./.test(source)) continue;
    assert.match(
        source,
        /^import\s+i18n\s+from\s+['"][^'"]*i18n\/index\.js['"];/m,
        `${path} calls i18n.t() and must import i18n`,
    );
}

// The vm harnesses below supply this as a sandbox global, so a rename in the
// module would go unnoticed there. Pin the declaration itself.
assert.match(
    dataMethods,
    /^const ANALYSIS_AUTO_LIMIT_BUDGET_MS = 5000;$/m,
    'data-methods declares the analysis budget the sandboxes stub',
);

// Leaving and re-entering an analysis must not turn the automatic fast preview
// into a silent one: the shortened range no longer looks expensive precisely
// because it was already cut, so the explanation has to be restated.
{
    const start = dataMethods.indexOf('proto._autoLimitAnalysisRange = function');
    const end = dataMethods.indexOf('\n};', start + 1) + 3;
    const reentryProto = {};
    vm.runInNewContext(dataMethods.slice(start, end), {
        proto: reentryProto,
        ANALYSIS_AUTO_LIMIT_BUDGET_MS: 5000,
        i18n: { t: () => 'about {seconds} s; {samples} samples', formatNumber: value => String(value) },
    });
    const times = { length: 20_000_000 };
    const harness = {
        files: new Map([['audio', { data: {} }]]),
        _isVisible: () => true,
        _getTransformedTimeDataForVariable: () => times,
        _lowerBound: () => 0,
        _upperBound: () => FFT_AUTO_TARGET_POINTS,
    };
    const state = {
        rangeFull: false,
        autoRangeLimited: true,
        autoRangeWarning: null,
        x1: 0,
        x2: FFT_AUTO_TARGET_POINTS - 1,
        warnings: [],
    };
    const restated = reentryProto._autoLimitAnalysisRange.call(
        harness,
        { mode: 'histogram', traces: [{ fileId: 'audio', varName: 'Left' }] },
        state,
        'histogram',
        { initial: true },
    );
    assert.equal(restated, true, 're-entry restates why the range is short');
    assert.ok(state.autoRangeWarning, 're-entry produces the auto-range warning again');
    // The array is built inside the vm realm, so compare contents, not shape.
    assert.equal(state.warnings.length, 1);
    assert.equal(state.warnings[0], state.autoRangeWarning);
    assert.equal(state.x2, FFT_AUTO_TARGET_POINTS - 1, 're-entry leaves the range untouched');

    // A user who widened the range owns it: no warning, no re-clamping.
    const owned = { ...state, autoRangeLimited: false, autoRangeWarning: null, warnings: [] };
    assert.equal(
        reentryProto._autoLimitAnalysisRange.call(
            harness,
            { mode: 'histogram', traces: [{ fileId: 'audio', varName: 'Left' }] },
            owned,
            'histogram',
            { initial: true },
        ),
        false,
        'a user-owned short range is left alone',
    );
    assert.equal(owned.autoRangeWarning, null);
}

// Chart creation awaits this promise. requestAnimationFrame never fires in a
// hidden document, so it must not be the only thing that can settle it.
{
    const interactionSource = read('src/plots/methods/interaction-methods.js');
    const start = interactionSource.indexOf('proto._yieldForDetailIndicatorPaint = function');
    const end = interactionSource.indexOf('\n};', start + 1) + 3;
    assert.ok(start >= 0 && end > start, 'paint yield helper can be isolated');
    const settlesWithin = async (globals, label) => {
        const yieldProto = {};
        vm.runInNewContext(interactionSource.slice(start, end), { proto: yieldProto, ...globals });
        await assert.doesNotReject(
            () => Promise.race([
                yieldProto._yieldForDetailIndicatorPaint(),
                new Promise((_, reject) => setTimeout(() => reject(new Error('never settled')), 2000)),
            ]),
            label,
        );
    };
    // A hidden document: rAF is suspended and delayed timers are throttled to
    // the point of uselessness, so only the zero-delay path can settle this.
    await settlesWithin({
        document: { hidden: true },
        requestAnimationFrame: () => {},
        setTimeout: (fn, ms) => setTimeout(fn, ms ? 60_000 : 0),
    }, 'the paint yield settles in a hidden document');
    // A visible document whose frames never arrive (occluded window).
    await settlesWithin({
        document: { hidden: false },
        requestAnimationFrame: () => {},
        setTimeout,
    }, 'the paint yield settles when no frame arrives');
}

console.log('Large-analysis responsiveness checks passed.');
