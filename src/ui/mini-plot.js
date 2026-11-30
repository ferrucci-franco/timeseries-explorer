// A small line plot on a canvas: the preview of the "Create data" page.
//
// The preview redraws while a slider moves, on a phone as on a desktop, and
// sits in a page that scrolls under the finger. A Plotly chart is the wrong
// tool for both: its redraw is tens of milliseconds, and it takes the touches
// the page needs to scroll. This draws a few thousand points in a millisecond
// or two, takes no pointer events, and reads its colours from the theme's CSS
// variables. It is a picture of the data, not an instrument: the plot the
// signal lands in after Create is the real one.

const TICK_STEPS = [1, 2, 2.5, 5, 10];

/** Round tick values covering [min, max], about `target` of them. */
export function niceTicks(min, max, target = 5) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
    if (max < min) [min, max] = [max, min];
    if (max === min) return [min];
    const raw = (max - min) / Math.max(1, target);
    const power = 10 ** Math.floor(Math.log10(raw));
    const step = (TICK_STEPS.find(candidate => candidate * power >= raw) || 10) * power;
    const first = Math.ceil(min / step - 1e-9) * step;
    const ticks = [];
    for (let value = first; value <= max + step * 1e-9; value += step) {
        // The sum drifts; the multiple is exact enough to print.
        ticks.push(Number((Math.round(value / step) * step).toPrecision(12)));
        if (ticks.length > 50) break;
    }
    return ticks;
}

/** A tick's text: as many decimals as the step between ticks needs. */
export function formatTick(value, step) {
    if (!Number.isFinite(value)) return '';
    if (value === 0) return '0';
    const abs = Math.abs(value);
    if (abs >= 1e6 || abs < 1e-4) return value.toExponential(1).replace('e+', 'e').replace('.0e', 'e');
    // As many decimals as the step has: 0.25 needs two, where its size alone
    // (10^-1) would print 0.3, 0.5, 0.8.
    let decimals = Math.max(0, Math.min(8, -Math.floor(Math.log10(Math.abs(step) || 1) + 1e-9)));
    while (decimals < 8 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-6) decimals++;
    let text = value.toFixed(decimals);
    if (decimals > 0) text = text.replace(/0+$/, '').replace(/\.$/, '');
    return text === '-0' ? '0' : text;
}

/** The range a plot shows for values in [min, max]: a margin, never empty. */
export function paddedRange(min, max, { includeZero = false, pad = 0.08 } = {}) {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return [-1, 1];
    if (includeZero) { min = Math.min(min, 0); max = Math.max(max, 0); }
    if (max === min) {
        const half = Math.abs(max) > 0 ? Math.abs(max) * 0.5 : 1;
        return [min - half, max + half];
    }
    const margin = (max - min) * pad;
    return [includeZero && min === 0 ? 0 : min - margin, max + margin];
}

/**
 * @param {HTMLElement} host an element with a size; the canvas fills it
 * @returns {{ draw(series: object): void, redraw(): void, destroy(): void, canvas: HTMLCanvasElement }}
 *   `draw({ x, y, fill?, xUnit?, xRange?, yRange?, title?, includeZero?,
 *   stairs?, points?, color?, others?, hideX? })` — `stairs` holds each value until
 *   the next sample; `points` marks every sample, and nothing else does: few
 *   samples or many, the line is a line until it is asked for its points
 *   (the canvas says what it drew: `data-marked`, the samples marked, and
 *   `data-stairs`); `others` are further series, `{ x, y, color, stairs? }`,
 *   drawn under the main one on the same axes; `hideX` leaves the time labels
 *   to the plot below (small multiples on one time axis)
 */
export function createMiniPlot(host) {
    const canvas = document.createElement('canvas');
    canvas.className = 'mini-plot-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(canvas);
    let current = null;
    let frame = 0;

    const cssVar = (style, name, fallback) => (style.getPropertyValue(name) || '').trim() || fallback;

    function paint() {
        frame = 0;
        const width = host.clientWidth;
        const height = host.clientHeight;
        if (!width || !height) return;
        const ratio = Math.min(3, window.devicePixelRatio || 1);
        if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const style = getComputedStyle(host);
        const text = cssVar(style, '--text-secondary', '#757575');
        const grid = cssVar(style, '--border-color', '#cccccc');
        const line = cssVar(style, '--mini-plot-line', cssVar(style, '--primary-color', '#2196F3'));
        const fontSize = width < 420 ? 10.5 : 11.5;
        ctx.font = `${fontSize}px ${cssVar(style, '--mini-plot-font', 'system-ui, -apple-system, "Segoe UI", sans-serif')}`;

        const series = current;
        const n = Math.min(series?.x?.length || 0, series?.y?.length || 0);
        let xMin = Infinity; let xMax = -Infinity; let yMin = Infinity; let yMax = -Infinity;
        for (let i = 0; i < n; i++) {
            const x = series.x[i]; const y = series.y[i];
            if (x < xMin) xMin = x;
            if (x > xMax) xMax = x;
            if (y === y && y !== Infinity && y !== -Infinity) {
                if (y < yMin) yMin = y;
                if (y > yMax) yMax = y;
            }
        }
        for (const other of series?.others || []) {
            const count = Math.min(other.x?.length || 0, other.y?.length || 0);
            for (let i = 0; i < count; i++) {
                const y = other.y[i];
                if (y === y && y !== Infinity && y !== -Infinity) {
                    if (y < yMin) yMin = y;
                    if (y > yMax) yMax = y;
                }
            }
        }
        if (series?.xRange) [xMin, xMax] = series.xRange;
        if (!(xMax > xMin)) { xMin = 0; xMax = 1; }
        const [y0, y1] = series?.yRange || paddedRange(yMin, yMax, { includeZero: !!series?.includeZero });

        const yTicks = niceTicks(y0, y1, height < 150 ? 3 : 5);
        const yStep = yTicks.length > 1 ? yTicks[1] - yTicks[0] : 1;
        const yLabels = yTicks.map(value => formatTick(value, yStep));
        const left = Math.ceil(Math.max(24, ...yLabels.map(label => ctx.measureText(label).width)) + 12);
        const right = 12;
        const top = series?.title ? 22 : 10;
        const bottom = series?.hideX ? 8 : 24;
        const plotWidth = Math.max(10, width - left - right);
        const plotHeight = Math.max(10, height - top - bottom);
        const px = x => left + ((x - xMin) / (xMax - xMin)) * plotWidth;
        const py = y => top + (1 - (y - y0) / (y1 - y0)) * plotHeight;

        // Grid and labels.
        ctx.lineWidth = 1;
        ctx.strokeStyle = grid;
        ctx.fillStyle = text;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'right';
        ctx.globalAlpha = 1;
        yTicks.forEach((value, index) => {
            const y = Math.round(py(value)) + 0.5;
            ctx.globalAlpha = value === 0 ? 0.9 : 0.45;
            ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + plotWidth, y); ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.fillText(yLabels[index], left - 7, y);
        });
        const xTicks = niceTicks(xMin, xMax, Math.max(2, Math.floor(plotWidth / 90)));
        const xStep = xTicks.length > 1 ? xTicks[1] - xTicks[0] : (xMax - xMin);
        ctx.textBaseline = 'top';
        ctx.textAlign = 'center';
        const unit = series?.xUnit ? ` ${series.xUnit}` : '';
        xTicks.forEach((value, index) => {
            const x = Math.round(px(value)) + 0.5;
            ctx.globalAlpha = 0.3;
            ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, top + plotHeight); ctx.stroke();
            ctx.globalAlpha = 1;
            if (series?.hideX) return;
            const label = formatTick(value, xStep) + (index === xTicks.length - 1 ? unit : '');
            const half = ctx.measureText(label).width / 2;
            ctx.fillText(label, Math.min(width - half - 2, Math.max(half + 2, x)), top + plotHeight + 6);
        });
        if (series?.title) {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.globalAlpha = 0.9;
            ctx.fillText(series.title, left, 4);
            ctx.globalAlpha = 1;
        }

        if (!n) return;
        // The curve, clipped to the plot.
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top - 1, plotWidth, plotHeight + 2);
        ctx.clip();
        const trace = (item, count) => {
            ctx.beginPath();
            let pen = false;
            let lastY = 0;
            for (let i = 0; i < count; i++) {
                const y = item.y[i];
                if (!(y === y) || y === Infinity || y === -Infinity) { pen = false; continue; }
                const X = px(item.x[i]); const Y = py(y);
                if (!pen) { ctx.moveTo(X, Y); pen = true; }
                else if (item.stairs) { ctx.lineTo(X, lastY); ctx.lineTo(X, Y); }
                else ctx.lineTo(X, Y);
                lastY = Y;
            }
        };
        for (const other of series.others || []) {
            const count = Math.min(other.x?.length || 0, other.y?.length || 0);
            trace(other, count);
            ctx.strokeStyle = other.color || text;
            ctx.globalAlpha = 0.75;
            ctx.lineWidth = count > 1500 ? 1 : 1.4;
            ctx.lineJoin = 'round';
            ctx.stroke();
            ctx.globalAlpha = 1;
        }
        const stroke = series.color || line;
        trace(series, n);
        ctx.strokeStyle = stroke;
        ctx.lineWidth = n > 1500 ? 1.1 : 1.8;
        ctx.lineJoin = 'round';
        ctx.stroke();
        if (series.fill) {
            ctx.lineTo(px(series.x[n - 1]), py(Math.max(y0, 0)));
            ctx.lineTo(px(series.x[0]), py(Math.max(y0, 0)));
            ctx.closePath();
            ctx.globalAlpha = 0.16;
            ctx.fillStyle = stroke;
            ctx.fill();
            ctx.globalAlpha = 1;
        }
        // Each sample marked, where that was asked for (`points`).
        const marked = !!series.points && n <= 600;
        canvas.dataset.marked = String(marked ? n : 0);
        canvas.dataset.stairs = String(!!series.stairs);
        if (marked) {
            ctx.fillStyle = stroke;
            const radius = n > 250 ? 1.6 : (n > 120 ? 2 : 2.4);
            for (let i = 0; i < n; i++) {
                const y = series.y[i];
                if (!(y === y)) continue;
                ctx.beginPath();
                ctx.arc(px(series.x[i]), py(y), radius, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        ctx.restore();
    }

    const schedule = () => {
        if (frame) return;
        frame = requestAnimationFrame(paint);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(host);

    return {
        canvas,
        draw(series) {
            current = series || null;
            schedule();
        },
        redraw: schedule,
        destroy() {
            observer?.disconnect();
            if (frame) cancelAnimationFrame(frame);
            canvas.remove();
        },
    };
}
