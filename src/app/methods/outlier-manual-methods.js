// Remove outliers → Manual: the points are picked on the plot.
//
// While the tool is open with this method, a drag on the time plot that draws
// the source no longer zooms: it draws a rectangle, and the points inside it
// are selected (with Alt held, or "Deselect" chosen in the panel, they are
// taken out of the selection). A click on a point selects it or takes it out.
// The wheel still zooms, so a glitch can be looked at closely first.
//
// What is kept is the list of those actions, in order, in the DATA's
// coordinates (the time of a row as the kernels read it and the value of the
// source: src/compute/kernels/outliers.js, "Picked by hand"), not the plot's.
// So the transformation means the same rows whatever the axes do later — a
// time shift, a gain, a zoom — and a lazy file, read a chunk at a time, flags
// exactly the rows the same file flags in memory. The plot's coordinates are
// turned into the data's here: the value through the file's gain and offset
// (the transform the plot applies), the time through the straight line that
// joins the plot's x of the rows to their time (every time display is one).
//
// The selected points are ringed on the plot (an SVG layer over it, which
// Plotly does not know about and cannot redraw away), and the Samples mark of
// that plot is turned on while the tool is open — a point has to be seen to be
// picked — and back off when it closes, if it was off.

import i18n from '../../i18n/index.js';
import {
    manualOutlierFlags,
    manualPointSelected,
    manualRowX,
    normalizeManualOps,
} from '../../compute/kernels/outliers.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// Below this many pixels of travel, a press and release is a click.
const CLICK_SLOP_PX = 4;
// How far from a point a click may land and still pick it.
const PICK_RADIUS_PX = 12;
// How many rings are drawn at most. The rings only show where the selection
// is; the count in the panel and the result cover every row.
const MAX_RINGS = 20000;
// A ring's radius, and the spacing (px) between selected points below which
// they are drawn as dots instead.
const RING_RADIUS_PX = 6;
const RING_SPACING_PX = 2 * RING_RADIUS_PX + 4;

/**
 * How the selected points are marked: rings where they stand apart, dots
 * where they crowd. The spacing is the median gap ACROSS between neighbours
 * in the order they are drawn: a signal seen from far off swings up and down
 * between samples a pixel apart, and its rings pile up on one another however
 * far each sample is from the one before.
 */
export function ringSize(points) {
    if (points.length < 2) return { radius: RING_RADIUS_PX, dense: false };
    const gaps = [];
    for (let k = 1; k < points.length; k++) gaps.push(Math.abs(points[k].px - points[k - 1].px));
    gaps.sort((a, b) => a - b);
    const spacing = gaps[Math.floor(gaps.length / 2)];
    if (spacing >= RING_SPACING_PX) return { radius: RING_RADIUS_PX, dense: false };
    return { radius: Math.max(1.5, Math.min(3, spacing * 0.45)), dense: true };
}

export function installOutlierManualMethods(TargetClass) {
    const proto = TargetClass.prototype;

    proto._initOutlierManual = function() {
        this._outlierManualOps = [];
        document.querySelectorAll('input[name="outlier-manual-mode"]').forEach(input => {
            input.addEventListener('change', () => this._syncOutlierManualStatus());
        });
        document.getElementById('outlier-manual-undo')?.addEventListener('click', () => this._undoOutlierManualOp());
        document.getElementById('outlier-manual-clear')?.addEventListener('click', () => this._clearOutlierManualOps());
        // One listener for every plot, in the capture phase: it sees the press
        // before Plotly's zoom box and the app's own gestures, and a plot that
        // is drawn again (a new div) needs nothing attached to it.
        const press = event => this._onOutlierManualPress(event);
        document.addEventListener('pointerdown', press, true);
        // Plotly starts its zoom box on mousedown (touchstart on a screen):
        // those are swallowed too where the pointer press was taken.
        const swallow = event => {
            if (this._outlierManualSwallow && this._outlierManualSwallow(event)) {
                event.stopPropagation();
                event.preventDefault();
            }
        };
        document.addEventListener('mousedown', swallow, true);
        document.addEventListener('touchstart', swallow, { capture: true, passive: false });
        document.addEventListener('click', swallow, true);
    };

    /** The operations picked so far (a copy). */
    proto._outlierManualSelection = function() {
        return normalizeManualOps(this._outlierManualOps);
    };

    proto._setOutlierManualOps = function(ops, options = {}) {
        this._outlierManualOps = normalizeManualOps(ops);
        if (options.silent) return;
        this._outlierManualChanged();
    };

    proto._clearOutlierManualOps = function() {
        if (!this._outlierManualOps?.length) return;
        this._outlierManualOps = [];
        this._outlierManualChanged();
    };

    proto._undoOutlierManualOp = function() {
        if (!this._outlierManualOps?.length) return;
        this._outlierManualOps = this._outlierManualOps.slice(0, -1);
        this._outlierManualChanged();
    };

    proto._pushOutlierManualOp = function(op) {
        const [clean] = normalizeManualOps([op]);
        if (!clean) return;
        this._outlierManualOps = [...(this._outlierManualOps || []), clean];
        this._outlierManualChanged();
    };

    proto._outlierManualChanged = function() {
        this._setOutlierMessage?.('', '');
        this._syncDataTools?.();
        this._handleDataToolPreviewChange?.({ immediate: true });
    };

    // ─── When it is on ─────────────────────────────────────────────────────

    /** The context of the selection when the manual method is open, else null. */
    proto._outlierManualContext = function() {
        if (this._getSelectedDataTool?.() !== 'removeOutliers') return null;
        if (this._getOutlierDetectorMethod?.() !== 'manual') return null;
        const context = this._getOutlierContext?.({ quiet: true });
        if (!context) return null;
        const panelId = this._dataToolPreviewPanelId(context);
        if (panelId === null) return { ...context, panelId: null, plot: null };
        const plot = this.plotManager.plots.get(panelId);
        return { ...context, panelId, plot };
    };

    proto._outlierManualDeselecting = function(event = null) {
        if (event?.altKey) return true;
        return document.querySelector('input[name="outlier-manual-mode"]:checked')?.value === 'deselect';
    };

    // Called from _syncDataTools: the Samples mark, the rings, the panel's line.
    proto._syncOutlierManualMode = function() {
        const context = this._outlierManualContext();
        const panelId = context?.panelId ?? null;
        // The Samples mark this tool turned on goes back off when the tool
        // leaves that plot (closed, another method, another plot).
        const forced = this._outlierManualSamplesPanel;
        if (forced && forced !== panelId) {
            this._outlierManualSamplesPanel = null;
            this._outlierManualSetSamples(forced, false);
        }
        if (panelId !== null && context.plot && !context.plot.showSamples && !context.plot.timeseriesStacked
            && this._outlierManualSamplesPanel !== panelId) {
            this._outlierManualSamplesPanel = panelId;
            this._outlierManualSetSamples(panelId, true);
        }
        this._outlierManualWatch(context);
        this._drawOutlierManualRings();
        this._syncOutlierManualStatus(context);
    };

    // Turning Samples on or off draws the plot again. The sync that asks for it
    // often runs in the same moment as another redraw of that plot (the
    // variable just created being added to it), and a plot drawn again before
    // Plotly has finished the drawing before is left half built. So the toggle
    // waits for the plot to be drawn and still, and for the state it was asked
    // for to still be wanted.
    proto._outlierManualSetSamples = function(panelId, on) {
        this._outlierManualSamplesTokens ||= new Map();
        const token = (this._outlierManualSamplesTokens.get(panelId) || 0) + 1;
        this._outlierManualSamplesTokens.set(panelId, token);
        let tries = 0;
        const attempt = () => {
            if (token !== this._outlierManualSamplesTokens.get(panelId)) return;
            const plot = this.plotManager.plots.get(panelId);
            if (!plot || plot.mode !== 'timeseries') return;
            const ready = typeof plot.div?.on === 'function' && plot.div._fullLayout && !plot.div._transitioning;
            if (!ready && ++tries < 40) {
                setTimeout(attempt, 100);
                return;
            }
            if (!!plot.showSamples !== on && (!on || !plot.timeseriesStacked)) this.plotManager._toggleSamples(panelId);
        };
        setTimeout(attempt, 150);
    };

    // The rings follow the plot: a zoom, a pan or a redraw moves the points.
    proto._outlierManualWatch = function(context) {
        const div = context?.plot?.div || null;
        // (a plot not drawn yet has no `on`: it is watched at a later sync)
        const watchable = typeof div?.on === 'function' ? div : null;
        if (this._outlierManualDiv === watchable) return;
        const previous = this._outlierManualDiv;
        if (previous && this._outlierManualAfterplot) {
            previous.removeListener?.('plotly_afterplot', this._outlierManualAfterplot);
            previous.removeListener?.('plotly_relayout', this._outlierManualAfterplot);
        }
        this._outlierManualDiv = watchable;
        if (previous && previous !== div) this._removeOutlierManualLayer(previous);
        if (!watchable) return;
        this._outlierManualAfterplot = () => {
            if (this._outlierManualRingFrame) return;
            this._outlierManualRingFrame = requestAnimationFrame(() => {
                this._outlierManualRingFrame = 0;
                this._drawOutlierManualRings();
            });
        };
        watchable.on('plotly_afterplot', this._outlierManualAfterplot);
        watchable.on('plotly_relayout', this._outlierManualAfterplot);
    };

    proto._syncOutlierManualStatus = function(context = undefined) {
        const el = document.getElementById('outlier-manual-count');
        const undo = document.getElementById('outlier-manual-undo');
        const clear = document.getElementById('outlier-manual-clear');
        const ops = this._outlierManualOps || [];
        if (undo) undo.disabled = !ops.length;
        if (clear) clear.disabled = !ops.length;
        if (!el) return;
        const ctx = context === undefined ? this._outlierManualContext() : context;
        if (!ctx) {
            el.textContent = '';
            return;
        }
        if (ctx.panelId === null) {
            el.textContent = i18n.t('outlierManualNoPlot');
            return;
        }
        if (!ops.length) {
            el.textContent = i18n.t('outlierManualNone');
            return;
        }
        if (ctx.lazy) {
            // A lazy file is not in memory: what the selection holds is counted
            // when the variable is made, over every row.
            el.textContent = i18n.t('outlierManualActions').replace('{n}', i18n.formatNumber(ops.length));
            return;
        }
        const count = this._outlierManualCount(ctx);
        el.textContent = (count === 1 ? i18n.t('outlierManualCountOne') : i18n.t('outlierManualCountMany'))
            .replace('{n}', i18n.formatNumber(count));
    };

    // Every row of a file in memory, through the very function the result is
    // computed with.
    proto._outlierManualCount = function(context) {
        const values = context.sourceVariable?.data;
        if (!values?.length) return 0;
        const time = this._getDataToolTimeContext(context.data, values.length);
        const xs = time.values && time.kind !== 'index' ? time.values : null;
        const flags = manualOutlierFlags(values, xs, 0, this._outlierManualOps || []);
        let n = 0;
        for (let i = 0; i < flags.length; i++) n += flags[i];
        return n;
    };

    // ─── From the plot to the data ─────────────────────────────────────────

    // The Plotly trace that draws the source, and the axes it is drawn on.
    proto._outlierManualGeometry = function(context) {
        const plot = context?.plot;
        const div = plot?.div;
        const fl = div?._fullLayout;
        if (!fl?.xaxis?._length) return null;
        const index = plot.traces.findIndex(trace => trace.fileId === context.fileId && trace.varName === context.sourceName);
        if (index < 0) return null;
        const traceState = plot.traces[index];
        const name = this.plotManager._traceName?.(traceState.varName, traceState.fileId);
        let gdTrace = div.data?.[index];
        if (name && gdTrace?.name !== name) gdTrace = (div.data || []).find(trace => trace.name === name) || gdTrace;
        const axisKey = gdTrace?.yaxis || this.plotManager._traceYAxis?.(traceState, plot) || 'y';
        const ya = fl[axisKey === 'y' ? 'yaxis' : `yaxis${axisKey.slice(1)}`] || fl.yaxis;
        const xa = fl.xaxis;
        if (!ya?._length) return null;
        return { div, xa, ya, gdTrace, map: this._outlierManualMap(context) };
    };

    // The plot's coordinates against the data's: y = gain·v + offset (the
    // file's transform, and the sign of an inverted trace), x = a·t + b fitted
    // through the first and the last row of the arrays in memory.
    proto._outlierManualMap = function(context) {
        const pm = this.plotManager;
        const { fileId, sourceName, data, sourceVariable } = context;
        const transform = pm._fileTransform?.(fileId) || { gain: 1, yOffset: 0 };
        const sign = pm.isVariableSignInverted?.(fileId, sourceName) ? -1 : 1;
        const gain = (Number(transform.gain) || 1) * sign;
        const yOffset = Number(transform.yOffset) || 0;
        const indexData = pm._getTransformIndexDataForVariable?.(fileId, sourceName) || { indexes: null, times: [] };
        const times = indexData.times || [];
        const length = sourceVariable?.data?.length || 0;
        const time = this._getDataToolTimeContext(data, length);
        const lazy = !!context.lazy;
        // A lazy file's arrays are its overview, and its time column holds each
        // sample's own time — or its row, for a file with no time of its own.
        const timeValues = lazy
            ? (time.values || this._outlierManualTimeData(data))
            : (time.values && time.kind !== 'index' ? time.values : null);
        const rowX = (k) => {
            const row = indexData.indexes ? indexData.indexes[k] : k;
            return manualRowX(timeValues, row);
        };
        let first = -1;
        let last = -1;
        for (let k = 0; k < times.length; k++) {
            if (Number.isFinite(Number(times[k])) && Number.isFinite(rowX(k))) { first = k; break; }
        }
        for (let k = times.length - 1; k >= 0; k--) {
            if (Number.isFinite(Number(times[k])) && Number.isFinite(rowX(k))) { last = k; break; }
        }
        let a = 1;
        let b = 0;
        if (first >= 0 && last > first) {
            const t0 = rowX(first);
            const t1 = rowX(last);
            const p0 = Number(times[first]);
            const p1 = Number(times[last]);
            if (t1 !== t0 && p1 !== p0) {
                a = (p1 - p0) / (t1 - t0);
                b = p0 - a * t0;
            }
        } else if (first >= 0) {
            b = Number(times[first]) - rowX(first);
        }
        return {
            toDataX: x => (x - b) / a,
            toDataY: y => (y - yOffset) / gain,
        };
    };

    proto._outlierManualTimeData = function(data) {
        const name = data?.metadata?.timeName;
        const variable = (name && data?.variables?.[name]) || Object.values(data?.variables || {}).find(v => v.kind === 'abscissa');
        return variable?.data || null;
    };

    // A pixel of the page → the axes' own numbers (a calendar axis: ms).
    proto._outlierManualPixelToPlot = function(geometry, clientX, clientY) {
        const { div, xa, ya } = geometry;
        const r = div.getBoundingClientRect();
        return {
            x: xa.p2c(clientX - r.left - xa._offset),
            y: ya.p2c(clientY - r.top - ya._offset),
        };
    };

    proto._outlierManualInside = function(geometry, clientX, clientY) {
        const { div, xa, ya } = geometry;
        const r = div.getBoundingClientRect();
        const px = clientX - r.left - xa._offset;
        const py = clientY - r.top - ya._offset;
        return px >= 0 && px <= xa._length && py >= 0 && py <= ya._length;
    };

    // The points the trace draws now, in pixels of the plot area and in the
    // data's coordinates.
    proto._outlierManualDrawnPoints = function(geometry) {
        const { gdTrace, xa, ya, map } = geometry;
        const xs = gdTrace?.x || [];
        const ys = gdTrace?.y || [];
        const n = Math.min(xs.length || 0, ys.length || 0);
        const points = [];
        for (let k = 0; k < n; k++) {
            const x = xa.d2c(xs[k]);
            const y = Number(ys[k]);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            const px = xa.c2p(x);
            const py = ya.c2p(y);
            if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
            points.push({ px, py, t: map.toDataX(x), v: map.toDataY(y) });
        }
        return points;
    };

    // ─── The gesture ───────────────────────────────────────────────────────

    proto._onOutlierManualPress = function(event) {
        // A second finger: the hand means to move or zoom the plot, not to draw.
        // The rectangle the first finger began is dropped, and the touch goes
        // on to the plot's own gestures (src/ui/plot-touch-gestures.js), which
        // read both fingers from this second finger's touchstart on: two
        // fingers pan and pinch, as anywhere else.
        if (this._outlierManualGesture && event.pointerId !== this._outlierManualGesture.pointerId) {
            this._outlierManualGesture.cancel();
            return;
        }
        if (event.button !== undefined && event.button !== 0) return;
        if (event.isPrimary === false) return;
        const context = this._outlierManualContext();
        if (!context?.plot?.div) return;
        const target = event.target;
        if (typeof target?.closest !== 'function' || !context.plot.div.contains(target)) return;
        // The legend, the mode bar and the app's own buttons keep their clicks.
        if (target.closest('.legend, .modebar, .modebar-container, button, input, select, a')) return;
        const geometry = this._outlierManualGeometry(context);
        if (!geometry || !this._outlierManualInside(geometry, event.clientX, event.clientY)) return;

        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const startY = event.clientY;
        const deselect = this._outlierManualDeselecting(event);
        // The mousedown (or touchstart) the browser sends after this press is
        // the one Plotly would start its zoom box on.
        // Each is swallowed once: the click that ends the gesture too, so a
        // click on a point does not also reach the plot.
        const pressAt = performance.now();
        const pending = new Set(['mousedown', 'touchstart', 'click']);
        this._outlierManualSwallow = (e) => {
            if (!pending.has(e.type)) return false;
            if (performance.now() - pressAt > (e.type === 'click' ? 60000 : 1000)) return false;
            pending.delete(e.type);
            return true;
        };
        const layer = this._outlierManualLayer(geometry.div);
        const box = document.createElementNS(SVG_NS, 'rect');
        box.setAttribute('class', `outlier-manual-box${deselect ? ' deselect' : ''}`);
        layer?.appendChild(box);
        const origin = geometry.div.getBoundingClientRect();
        let moved = false;
        const draw = (x, y) => {
            const x0 = Math.min(startX, x) - origin.left;
            const y0 = Math.min(startY, y) - origin.top;
            box.setAttribute('x', String(x0));
            box.setAttribute('y', String(y0));
            box.setAttribute('width', String(Math.abs(x - startX)));
            box.setAttribute('height', String(Math.abs(y - startY)));
        };
        const pointerId = event.pointerId;
        const mine = (e) => e.pointerId === undefined || pointerId === undefined || e.pointerId === pointerId;
        const stop = () => {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onUp, true);
            box.remove();
            if (this._outlierManualGesture?.pointerId === pointerId) this._outlierManualGesture = null;
        };
        const onMove = (e) => {
            if (!mine(e)) return;
            if (Math.abs(e.clientX - startX) > CLICK_SLOP_PX || Math.abs(e.clientY - startY) > CLICK_SLOP_PX) moved = true;
            if (moved) draw(e.clientX, e.clientY);
            e.preventDefault();
        };
        const onUp = (e) => {
            if (!mine(e)) return;
            stop();
            // A release with no click after it (a drag): nothing left to swallow
            // but the mousedown that came with the press.
            if (moved) setTimeout(() => { this._outlierManualSwallow = null; }, 0);
            if (e.type === 'pointercancel') return;
            if (moved) this._outlierManualRectangle(context, geometry, startX, startY, e.clientX, e.clientY, deselect);
            else this._outlierManualClick(context, geometry, startX, startY);
        };
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onUp, true);
        this._outlierManualGesture = {
            pointerId,
            cancel: () => {
                stop();
                // Nothing more of this press is swallowed: the touches that
                // follow are the plot's.
                this._outlierManualSwallow = null;
            },
        };
    };

    proto._outlierManualRectangle = function(context, geometry, ax, ay, bx, by, deselect) {
        const a = this._outlierManualPixelToPlot(geometry, ax, ay);
        const b = this._outlierManualPixelToPlot(geometry, bx, by);
        const { map } = geometry;
        this._pushOutlierManualOp({
            op: deselect ? 'remove' : 'add',
            t0: map.toDataX(a.x), t1: map.toDataX(b.x),
            v0: map.toDataY(a.y), v1: map.toDataY(b.y),
        });
    };

    // The drawn point nearest the click, within reach, changes side.
    proto._outlierManualClick = function(context, geometry, clientX, clientY) {
        const r = geometry.div.getBoundingClientRect();
        const px = clientX - r.left - geometry.xa._offset;
        const py = clientY - r.top - geometry.ya._offset;
        let best = null;
        let bestD = PICK_RADIUS_PX * PICK_RADIUS_PX;
        for (const point of this._outlierManualDrawnPoints(geometry)) {
            const d = (point.px - px) ** 2 + (point.py - py) ** 2;
            if (d <= bestD) { bestD = d; best = point; }
        }
        if (!best) return;
        this._pushOutlierManualOp({ op: 'toggle', t: best.t, v: best.v });
    };

    // ─── The rings ─────────────────────────────────────────────────────────

    proto._outlierManualLayer = function(div) {
        if (!div) return null;
        let layer = div.querySelector(':scope > svg.outlier-manual-layer');
        if (!layer) {
            layer = document.createElementNS(SVG_NS, 'svg');
            layer.setAttribute('class', 'outlier-manual-layer');
            layer.setAttribute('aria-hidden', 'true');
            if (getComputedStyle(div).position === 'static') div.style.position = 'relative';
            div.appendChild(layer);
        }
        return layer;
    };

    proto._removeOutlierManualLayer = function(div) {
        div?.querySelector?.(':scope > svg.outlier-manual-layer')?.remove();
    };

    proto._drawOutlierManualRings = function() {
        const context = this._outlierManualContext();
        const div = context?.plot?.div || null;
        if (!div) {
            if (this._outlierManualDiv) this._removeOutlierManualLayer(this._outlierManualDiv);
            return;
        }
        const layer = this._outlierManualLayer(div);
        if (!layer) return;
        layer.querySelectorAll('.outlier-manual-ring').forEach(ring => ring.remove());
        const ops = normalizeManualOps(this._outlierManualOps);
        if (!ops.length) return;
        const geometry = this._outlierManualGeometry(context);
        if (!geometry) return;
        const { xa, ya } = geometry;
        const selected = [];
        for (const point of this._outlierManualDrawnPoints(geometry)) {
            if (point.px < 0 || point.px > xa._length || point.py < 0 || point.py > ya._length) continue;
            if (!manualPointSelected(ops, point.t, point.v)) continue;
            selected.push(point);
            if (selected.length >= MAX_RINGS) break;
        }
        // A ring a point is for points a ring apart. Where the selected points
        // are closer than that — a smooth stretch of a densely sampled signal
        // — rings of 6 px merged into a red band that hid the curve and the
        // preview under it. There each point is a dot as small as the spacing
        // allows: the stretch reads as the curve drawn red.
        const { radius, dense } = ringSize(selected);
        const fragment = document.createDocumentFragment();
        for (const point of selected) {
            const ring = document.createElementNS(SVG_NS, 'circle');
            ring.setAttribute('class', `outlier-manual-ring${dense ? ' dense' : ''}`);
            ring.setAttribute('cx', String(point.px + xa._offset));
            ring.setAttribute('cy', String(point.py + ya._offset));
            ring.setAttribute('r', String(radius));
            fragment.appendChild(ring);
        }
        layer.appendChild(fragment);
    };
}
