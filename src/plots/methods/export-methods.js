import Plotly from '../../vendor/plotly.js';
import i18n from '../../i18n/index.js';
import Modal from '../../ui/modal.js';
import PlotExportDialog from '../../ui/plot-export-dialog.js';
import { canShareFiles, downloadFile, exportFile, shareFile } from '../../utils/file-share.js';

/**
 * Panel export — the download button and everything behind it.
 *
 * The panel used to have a CSV button that wrote a file on click. It now has a
 * download button that opens one dialog offering the same CSV plus the plot
 * itself as PNG (with a quality multiplier) or SVG. Panels that show more than
 * one chart let the user pick which to save: time series + spectrum /
 * histogram / heatmap / profile / correlation, the 2D fit workspace, and the
 * Integral panel, which shows three (time series, bars and — when it is
 * legitimate — the pie).
 *
 * The CSV writing itself stays in plot-manager (_exportCSV) and in the 2D fit
 * methods; this file only routes to them. So does the WAV (#92): what the
 * audio strip plays, written by audio-wav-methods.js; the audio strip's ⬇
 * opens this same dialog on it.
 */

// Node.DOCUMENT_POSITION_FOLLOWING — "b comes after a in the document".
const DOCUMENT_POSITION_FOLLOWING = 4;

// What each theme offered by the export dialog means. A forced theme reuses
// the app's own theme update, so it covers fonts, grid and legend and not just
// the paper; 'current' is absent because it repaints nothing.
const EXPORT_THEMES = {
    light: { theme: 'light' },
    dark: { theme: 'dark' },
    'light-transparent': { theme: 'light', transparent: true },
};

const CLEAR_COLOR = 'rgba(0,0,0,0)';

const readLayoutPath = (layout, path) => path.split('.')
    .reduce((node, key) => (node === null || node === undefined ? undefined : node[key]), layout);

// Plotly hands back a data URL. Large PNGs make very long ones, and some
// browsers refuse to navigate to those, so the download goes through a blob.
const dataUrlToBlob = (dataUrl) => {
    const separator = dataUrl.indexOf(',');
    const head = dataUrl.slice(0, separator);
    const body = dataUrl.slice(separator + 1);
    const mime = head.slice(5).split(';')[0] || 'application/octet-stream';
    if (!head.includes('base64')) return new Blob([decodeURIComponent(body)], { type: mime });
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
};

export function installPlotExportMethods(TargetClass) {
    const proto = TargetClass.prototype;

    // Every live Plotly chart in the panel, in the order they are drawn.
    proto._exportableCharts = function(plot) {
        if (!plot) return [];
        const analysisMode = ['fft', 'histogram', 'heatmap', 'temporal-profile', 'integral', 'curve-fit', 'trend', 'correlation'].includes(plot.mode);
        const inFitWorkspace = plot.mode === 'phase2d' && !!plot.phase2dFitTimeDiv;
        // In the 2D fit workspace plot.div is the scatter and the extra chart is
        // the time series; in the analysis modes plot.div is the time series.
        const mainLabelKey = inFitWorkspace ? 'modePhase2d'
            : analysisMode ? 'modeTimeseries'
                : ({
                    timeseries: 'modeTimeseries',
                    phase2d: 'modePhase2d',
                    phase2dt: 'modePhase2dt',
                    phase3d: 'modePhase3d',
                }[plot.mode] || (plot.mode === 'state-anim'
                    ? ((plot.stateAnimDim || 2) >= 3 ? 'modeStateAnim3d' : 'modeStateAnim2d')
                    : 'modeTimeseries'));

        const charts = [];
        const add = (div, id, labelKey) => {
            // _fullLayout appears once Plotly has drawn: a container that is
            // still empty has nothing to export.
            if (!div || !div._fullLayout) return;
            charts.push({
                id,
                div,
                label: i18n.t(labelKey),
                width: Math.max(1, Math.round(div._fullLayout.width || div.clientWidth || 800)),
                height: Math.max(1, Math.round(div._fullLayout.height || div.clientHeight || 450)),
            });
        };

        add(plot.div, inFitWorkspace ? 'scatter' : (analysisMode ? 'time' : 'plot'), mainLabelKey);
        add(plot.phase2dFitTimeDiv, 'time', 'modeTimeseries');
        add(plot.fftDiv, 'spectrum', 'exportChartSpectrum');
        add(plot.histogramDiv, 'histogram', 'exportChartHistogram');
        add(plot.heatmapDiv, 'heatmap', 'modeHeatmapLabel');
        add(plot.temporalProfileDiv, 'profile', 'temporalProfileModeLabel');
        add(plot.integralDiv, 'bars', 'exportChartBars');
        // The pie div exists whether or not a pie is drawn in it, so an empty
        // one must not be offered: exporting it would hand back a blank square.
        if (plot._integralPieVisible) add(plot.integralPieDiv, 'pie', 'exportChartPie');
        add(plot.correlationDiv, 'correlation', 'modeCorrelationLabel');
        add(plot.curveFitResidualDiv, 'residuals', 'curveFitResidualAxis');

        charts.sort((a, b) => (
            (a.div.compareDocumentPosition(b.div) & DOCUMENT_POSITION_FOLLOWING) ? -1 : 1
        ));
        return charts;
    };

    // The chart the user is working in, which is the one they mean by "this
    // plot": the analysis pane when the panel has one.
    proto._defaultExportChartId = function(plot, charts) {
        const preferred = {
            fft: 'spectrum',
            histogram: 'histogram',
            heatmap: 'heatmap',
            'temporal-profile': 'profile',
            integral: 'bars',
            correlation: 'correlation',
        }[plot?.mode];
        if (preferred && charts.some(chart => chart.id === preferred)) return preferred;
        return charts[0]?.id || '';
    };

    // Why this panel has no data table to offer, or '' when CSV is available.
    // The dialog shows the reason on a disabled option instead of hiding it,
    // so the answer to "where did CSV go?" is in the dialog.
    proto._csvExportBlockedReason = function(plot) {
        if (!plot) return '';
        if (plot.mode === 'heatmap') return i18n.t('heatmapExportPending');
        // Until now FFT always had "data" to give, because it was giving the
        // time series. The spectrum can genuinely not be there yet — still
        // computing, or refused for a signal it cannot transform — and the
        // dialog says so instead of writing an empty file.
        if (plot.mode === 'fft' && !plot._fftSpectraFull?.length) return i18n.t('exportCsvUnavailableSpectrum');
        if (plot.mode === 'histogram' && !this._histogramExportTable(plot).columns.length) return i18n.t('exportCsvUnavailableHistogram');
        if (plot.mode === 'temporal-profile') return i18n.t('exportCsvUnavailableProfile');
        // The Integral table IS its analysis, so it is only unavailable while
        // there is no result yet — an empty click on Download would otherwise
        // look like a bug.
        if (plot.mode === 'integral' && !this._integralExportTable?.(plot)?.rows.length) {
            return i18n.t('exportCsvUnavailableIntegral');
        }
        if (plot.mode === 'correlation' && plot.correlation?.dirty) return i18n.t('exportCsvUnavailableStale');
        if (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled
            && this._ensurePhase2dState?.(plot)?.dirty) return i18n.t('phase2dFitCsvDirty');
        return '';
    };

    // Default file name per format. The CSV names are the ones the CSV button
    // wrote before, so an established workflow keeps finding its files.
    proto._defaultExportBaseName = function(plot, format, chart, chartCount) {
        if (format === 'csv') {
            if (plot.mode === 'curve-fit') return 'curve_fit';
            if (plot.mode === 'trend') return 'trend_segments';
            return (plot.mode === 'phase2d' && plot.phase2d?.fitEnabled)
                ? 'phase2d_fit'
                : `${plot.mode}_export`;
        }
        const mode = plot.mode === 'temporal-profile' ? 'profile' : plot.mode;
        return chartCount > 1 && chart ? `${mode}_${chart.id}` : mode;
    };

    proto._openExportDialog = async function(panelId, { preselect = '' } = {}) {
        const plot = this.plots.get(panelId);
        if (!plot || !this._hasContent(plot)) return;

        const charts = this._exportableCharts(plot);
        const csvBlockedReason = this._csvExportBlockedReason(plot);
        // WAV: what the audio strip plays, offered disabled with its reason
        // where nothing in the panel can be heard.
        const wavPlan = this._wavExportPlan?.(plot) || null;
        const wav = wavPlan ? {
            ...wavPlan,
            estimate: choice => this._wavEstimate(plot, choice),
            baseName: choice => this._wavBaseName(plot, choice),
        } : null;
        if (!charts.length && csvBlockedReason && (!wav || wav.blockedReason)) {
            Modal.alert(i18n.t('exportDialogTitle'), csvBlockedReason, { icon: false });
            return;
        }

        // A time-series panel over several files: whether its CSV can join
        // them in time, one time column for all (the default when it can).
        const concat = !csvBlockedReason ? this._timeseriesConcatPlan?.(plot) : null;
        const result = await PlotExportDialog.open({
            // Where the browser can hand a file of that type to the device's
            // share sheet, the dialog offers Share beside Download.
            canShare: format => canShareFiles(format),
            contextLabel: charts.map(chart => chart.label).join(' · '),
            charts: charts.map(({ id, label, width, height }) => ({ id, label, width, height })),
            defaultChartId: this._defaultExportChartId(plot, charts),
            csvBlockedReason,
            defaultBaseName: (format, chart) => this._defaultExportBaseName(
                plot,
                format,
                chart ? charts.find(entry => entry.id === chart.id) : null,
                charts.length,
            ),
            csvLayout: concat ? {
                available: concat.available,
                reason: concat.reason,
                fileCount: concat.fileCount,
                boundaryInstants: concat.boundaryInstants,
            } : null,
            wav,
            preselect,
        });
        if (!result) return;

        // Where the file goes, read by _saveExportBlob when the file is ready.
        // Held for the whole export: a CSV is written in chunks first.
        this._exportDelivery = result.delivery === 'share' ? 'share' : 'download';
        try {
            await this._runExport(panelId, plot, charts, result);
        } finally {
            this._exportDelivery = null;
        }
    };

    proto._runExport = async function(panelId, plot, charts, result) {
        if (result.format === 'wav') {
            await this._exportWav(panelId, plot, result);
            return;
        }
        if (result.format === 'csv') {
            // Awaited: a large table is now written in chunks, and the caller
            // going on while it does would leave the dialog's own teardown
            // racing the overlay that reports it.
            await this._exportCSV(panelId, {
                fileName: result.fileName,
                baseName: result.baseName,
                timeLayout: result.timeLayout,
                boundaryMode: result.boundaryMode,
                sourceColumn: result.sourceColumn,
                table: result.table,
            });
            return;
        }
        const chart = charts.find(entry => entry.id === result.chartId) || charts[0];
        if (!chart) return;
        await this._exportPlotImage(panelId, plot, chart, result);
    };

    /**
     * Write the WAV the dialog asked for, then save it. A long one — a file in
     * memory-saving mode, or a long range — shows the busy overlay with its
     * progress and a Cancel that aborts the read of the file.
     */
    proto._exportWav = async function(panelId, plot, result) {
        const choice = result.wav;
        if (!choice) return null;
        const estimate = this._wavEstimate(plot, choice);
        const lazy = this._wavChosenSources(plot, choice).some(source => source?.status?.lazy);
        const controller = new AbortController();
        const token = {
            get cancelled() { return controller.signal.aborted; },
            set cancelled(value) { if (value) controller.abort(); },
        };
        const big = lazy || !(estimate.frames * (estimate.channels || 1) < 2000000);
        const overlay = big ? this.onBusyOverlay?.({ title: i18n.t('exportWavBuilding'), token }) : null;
        let written = null;
        try {
            written = await this._writeWav(plot, choice, {
                signal: controller.signal,
                onProgress: ({ pass, rows, frames }) => {
                    if (!overlay) return;
                    overlay.progress(pass === 1
                        ? i18n.t('exportWavProgressRead').replace('{done}', i18n.formatNumber(rows))
                        : i18n.t('exportWavProgressWrite')
                            .replace('{done}', i18n.formatNumber(rows))
                            .replace('{total}', i18n.formatNumber(frames)));
                },
            });
        } catch (error) {
            if (controller.signal.aborted || error?.name === 'AbortError') return null;
            Modal.alert(i18n.t('exportWavFailedTitle'), i18n.t('audioReadFailed'), {
                details: error?.message || String(error),
                detailsLabel: i18n.t('exportFailedDetails'),
            });
            return null;
        } finally {
            overlay?.close();
        }
        if (written?.error) {
            Modal.alert(i18n.t('exportWavFailedTitle'), this._wavErrorText(plot, written.error), { icon: '⚠️' });
            return null;
        }
        await this._saveExportBlob(written.blob, result.fileName);
        return result.fileName;
    };

    /**
     * A chart of a panel as an image, drawn as the export draws it: in the
     * theme asked for ('' for the app's), which the chart is given back after.
     * What the export saves, and what capture_plot hands an AI assistant
     * (src/ai/commands.js). Resolves to a data URL.
     */
    proto._plotImageDataUrl = async function(panelId, plot, chart, {
        format = 'png', scale = 1, theme = '', width = chart.width, height = chart.height,
    } = {}) {
        const restore = await this._applyExportTheme(panelId, plot, chart.div, theme);
        try {
            return await Plotly.toImage(chart.div, {
                format,
                width,
                height,
                // Plotly multiplies the requested size by the scale; SVG is
                // resolution-independent, so only PNG uses the multiplier.
                scale: format === 'png' ? scale : 1,
            });
        } finally {
            await restore();
        }
    };

    proto._exportPlotImage = async function(panelId, plot, chart, { format, scale, theme, fileName }) {
        let blob = null;
        try {
            blob = dataUrlToBlob(await this._plotImageDataUrl(panelId, plot, chart, { format, scale, theme }));
        } catch (error) {
            Modal.alert(i18n.t('exportFailedTitle'), i18n.t('exportFailedBody'), {
                details: error?.message || String(error),
                detailsLabel: i18n.t('exportFailedDetails'),
            });
        }
        // After the chart has its own theme back: a share sheet can stay open
        // for as long as the user likes.
        if (blob) await this._saveExportBlob(blob, fileName);
    };

    /**
     * Every export's last step: the file to the device's share sheet when the
     * export dialog's Share was pressed, downloaded otherwise.
     *
     * The browser opens the share sheet only close to a tap. A file that took
     * longer than that to build (a large PNG or CSV; Safari allows least) gets
     * a short "ready" question whose button is the fresh tap it needs. Closing
     * the sheet is not an error. A share that fails otherwise downloads the
     * file instead, and says so.
     */
    proto._saveExportBlob = async function(blob, fileName) {
        if (this._exportDelivery !== 'share') {
            downloadFile(blob, fileName);
            return 'downloaded';
        }
        const file = exportFile(blob, fileName);
        let outcome = await shareFile(file);
        if (outcome === 'needs-gesture') {
            const choice = await Modal.choice(i18n.t('exportReadyBody').replace('{name}', fileName), {
                title: i18n.t('exportReadyTitle'),
                icon: false,
                className: 'modal-dialog-export-ready',
                // The action last: on the right of a desktop row, and on top
                // of the phone's stacked buttons.
                choices: [
                    { text: i18n.t('exportDownload'), value: 'download', className: 'modal-btn-secondary-confirm export-ready-download' },
                    { text: i18n.t('exportShare'), value: 'share', className: 'modal-btn-confirm export-ready-share', autoFocus: true },
                ],
            });
            if (choice === 'download') {
                downloadFile(blob, fileName);
                return 'downloaded';
            }
            if (choice !== 'share') return 'cancelled';
            outcome = await shareFile(file);
        }
        if (outcome === 'shared' || outcome === 'cancelled') return outcome;
        // Refused twice, or a share target that failed: the file is not lost.
        downloadFile(blob, fileName);
        const error = outcome?.error;
        Modal.alert(i18n.t('exportDialogTitle'), i18n.t('exportShareFailed'), {
            icon: '⚠️',
            details: error ? (error.message || String(error)) : '',
            detailsLabel: i18n.t('exportFailedDetails'),
        });
        return 'downloaded';
    };

    /**
     * Repaint the chart in the theme chosen for the export, and hand back the
     * undo.
     *
     * Plotly renders whatever is on screen, so a figure for a white page has to
     * be a white figure for as long as it takes to snapshot it — and a light
     * figure means light everywhere, not white paper under the dark theme's
     * grey text. The dialog's default ("current theme") changes nothing at all.
     */
    proto._applyExportTheme = async function(panelId, plot, div, theme) {
        const noop = () => Promise.resolve();
        const preset = EXPORT_THEMES[theme];
        if (!preset) return noop;
        // Asking for the theme the app is already in is the default in
        // disguise: repainting it would only cost a flicker.
        if (preset.theme === this.theme && !preset.transparent) return noop;

        // A Calendar Heatmap needs its per-signal axes rebuilt, not just
        // relayouted — same reason the app re-renders it on a theme change.
        const rebuildsHeatmap = plot.mode === 'heatmap' && div === plot.heatmapDiv
            && !!this._renderCalendarHeatmapModels;
        const renderHeatmap = (asTheme) => {
            const realTheme = this.theme;
            this.theme = asTheme;
            const done = Promise.resolve(this._renderCalendarHeatmapModels(panelId, plot, { preserveView: true }));
            this.theme = realTheme;
            return done;
        };

        const update = {};
        if (!rebuildsHeatmap) {
            const realTheme = this.theme;
            this.theme = preset.theme;
            try { Object.assign(update, this._themeRelayoutUpdate(plot)); }
            finally { this.theme = realTheme; }
        }
        // Transparent is a variant of a theme, not a theme of its own: the paper
        // goes away, the text and grid stay whatever the theme made them.
        if (preset.transparent) {
            update.paper_bgcolor = CLEAR_COLOR;
            update.plot_bgcolor = CLEAR_COLOR;
            if (div._fullLayout?.scene) update['scene.bgcolor'] = CLEAR_COLOR;
        }

        // Undo from what the chart actually had, not from what the theme says
        // it should have: the two differ once the user has zoomed a 3D scene or
        // an analysis pane has painted itself. Read before anything moves.
        const previous = {};
        for (const key of Object.keys(update)) {
            const value = readLayoutPath(div._fullLayout, key);
            if (value !== undefined) previous[key] = value;
        }

        if (rebuildsHeatmap) await renderHeatmap(preset.theme);
        if (Object.keys(update).length) await Plotly.relayout(div, update);
        this._refreshAxisDecorations?.(plot);
        this._refreshOriginCross?.(plot);
        return async () => {
            if (Object.keys(previous).length) await Plotly.relayout(div, previous);
            if (rebuildsHeatmap) await renderHeatmap(this.theme);
            this._refreshAxisDecorations?.(plot);
            this._refreshOriginCross?.(plot);
        };
    };
}
