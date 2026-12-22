// The demos of the animated guide (see guide.js).
//
// Each chapter opens some data in a fresh copy of the app (`setup`, hidden
// behind the "Loading…" veil) and then plays the feature with the gestures of a
// person (`run`): d.tap, d.plot, d.choose, d.slide, d.type…, with one short
// caption per step (d.say) and a camera that looks where it happens (d.cam).
//
// To add a demo: add a chapter here. Keep the captions short — the demo shows.
// Every text is { en, fr, es, it, zh }; a missing language falls back to English.
//
// The data is made up and generated here, seeded, so nothing has to be
// downloaded and every run shows the same curves. The exception is the PyPSA
// network, a small file under public/examples/guide/ written by
// scripts/gen-guide-pypsa-example.py.

import { pendulumResultMat, PENDULUM_RUNS } from './guide-om-result.js';

const say = (en, fr, es, it, zh) => ({ en, fr, es, it, zh });

export const GUIDE_GROUPS = {
    import: say('Import', 'Importer', 'Importar', 'Importare', '导入'),
    plots: say('Plots', 'Graphiques', 'Gráficos', 'Grafici', '图表'),
    signals: say('New signals', 'Nouveaux signaux', 'Nuevas señales', 'Nuovi segnali', '新信号'),
    analysis: say('Analysis', 'Analyse', 'Análisis', 'Analisi', '分析'),
    tools: say('With your tools', 'Avec vos outils', 'Con sus herramientas', 'Con i tuoi strumenti', '配合你的工具'),
    ai: say('With an AI', 'Avec une IA', 'Con una IA', 'Con un’IA', '配合 AI'),
    python: say('With Python', 'Avec Python', 'Con Python', 'Con Python', '配合 Python'),
    phone: say('On a phone or a tablet', 'Sur téléphone ou tablette', 'En un teléfono o una tableta', 'Su telefono o tablet', '在手机或平板上'),
};

// ─── Made-up data ──────────────────────────────────────────────────────────

function random(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}
const pad2 = (n) => String(n).padStart(2, '0');

// A logger that writes US dates (month first) in a Date and a Time column.
// Nine days in March: every date is also a valid day-first date, which is the
// case no reader can settle by itself.
function loggerCsv() {
    const rnd = random(11);
    const lines = ['Date,Time,power_kW,temperature_C'];
    for (let i = 0; i < 24 * 9; i++) {
        const d = new Date(Date.UTC(2025, 2, 1, i));
        const h = d.getUTCHours();
        const sun = Math.max(0, Math.sin((Math.PI * (h - 6)) / 12));
        const power = 4.6 * sun * (0.75 + 0.25 * rnd());
        const temp = 12 + 7 * Math.sin((Math.PI * (h - 9)) / 12) + 0.6 * (rnd() - 0.5) + 0.3 * (i / 24);
        lines.push(`${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())}/${d.getUTCFullYear()},${pad2(h)}:00,${power.toFixed(3)},${temp.toFixed(2)}`);
    }
    return lines.join('\n');
}

// A vibration with two tones (50 Hz and 120 Hz) buried in noise, sampled at 1 kHz.
function motorCsv() {
    const rnd = random(42);
    const lines = ['time,vibration,current'];
    for (let i = 0; i < 4000; i++) {
        const t = i / 1000;
        const vibration = Math.sin(2 * Math.PI * 50 * t) + 0.5 * Math.sin(2 * Math.PI * 120 * t) + 1.6 * (rnd() - 0.5);
        const current = 2 * Math.sin(2 * Math.PI * 50 * t + 1) + 0.2 * (rnd() - 0.5);
        lines.push(`${t.toFixed(3)},${vibration.toFixed(4)},${current.toFixed(4)}`);
    }
    return lines.join('\n');
}

// Eight weeks of hourly consumption of a building: a morning and an evening
// peak on working days, a flatter weekend.
function buildingCsv() {
    const rnd = random(7);
    const lines = ['timestamp,load_kW,pv_kW'];
    const t0 = Date.UTC(2025, 2, 3);
    for (let i = 0; i < 24 * 7 * 8; i++) {
        const d = new Date(t0 + i * 3600e3);
        const h = d.getUTCHours();
        const workday = (d.getUTCDay() + 6) % 7 < 5;
        const load = workday
            ? 30 + 25 * Math.exp(-((h - 9) ** 2) / 8) + 35 * Math.exp(-((h - 19) ** 2) / 6)
            : 28 + 22 * Math.exp(-((h - 13) ** 2) / 18);
        const pv = Math.max(0, 40 * Math.sin((Math.PI * (h - 6)) / 12)) * (0.5 + 0.5 * rnd());
        lines.push(`${d.toISOString().slice(0, 19).replace('T', ' ')},${(load + 6 * (rnd() - 0.5)).toFixed(2)},${pv.toFixed(2)}`);
    }
    return lines.join('\n');
}

// The speed of a motor shaft read from an encoder: a ramp up, a plateau, a
// ramp down, with measurement noise and four glitches of the counter.
function shaftSpeedCsv({ spikes = true } = {}) {
    const rnd = random(5);
    const smooth = (u) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
    const glitches = new Map(spikes ? [[310, 7], [777, -6], [1130, 7], [1502, -5]] : []);
    const lines = ['time [s],speed [rad/s]'];
    for (let i = 0; i < 2000; i++) {
        const t = i / 100;
        const speed = 10 * (smooth((t - 2) / 5) - smooth((t - 12) / 5)) + 0.6 * (rnd() - 0.5) + (glitches.get(i) || 0);
        lines.push(`${t.toFixed(2)},${speed.toFixed(4)}`);
    }
    return lines.join('\n');
}

// A pendulum's angle logged every 20 ms, with three kinds of trouble: two
// spikes, two bursts where the sensor reads 180° (stuck, a value no swing
// reaches), and a row the logger wrote out of place — the first row of the
// file belongs at 31.3 s and reads 0°, a glitch inside a swing that neither
// detector sees (it is next to the real sample of that instant once sorted).
function pendulumLoggerCsv() {
    const rnd = random(19);
    const rows = [];
    for (let i = 0; i < 2000; i++) {
        const t = i / 50;
        let a = 40 * Math.exp(-t / 60) * Math.sin((2 * Math.PI * t) / 1.85) + 0.3 * (rnd() - 0.5);
        if (i === 260) a = 85;
        if (i === 1210) a = -80;
        if ((i >= 700 && i < 705) || (i >= 1600 && i < 1604)) a = 180;
        rows.push([t.toFixed(2), a.toFixed(2)]);
    }
    // The out-of-place row: a sample in the middle of a rising swing.
    let g = 1500;
    while (!(Number(rows[g][1]) > -12 && Number(rows[g][1]) < -8 && Number(rows[g + 1][1]) > Number(rows[g][1]))) g++;
    return ['time [s],angle [deg]', `${rows[g][0]},0.00`, ...rows.map((r) => r.join(','))].join('\n');
}

// Two hours of a thermal loop — a heat exchanger fed by a pump with stages —
// logged every ten seconds: the volume flow, and the water temperature at the
// inlet and at the outlet. The pump changes stage four times and is off for a
// quarter of an hour; the outlet follows each change with a first-order lag,
// and the inlet drifts slowly upwards. With `heat`, the file holds the heat
// flow instead of the two temperatures, as a logger that computes it would:
// flow / 60 × 4.186 × (T_out − T_in), in kW (water: 1 kg per litre,
// 4.186 kJ/(kg·K)) — and its time is the seconds since the start, not the
// time of day.
function thermalLoopCsv({ heat = false } = {}) {
    const rnd = random(23);
    const lines = [heat ? 'time [s],flow_Lpm [L/min],heat [kW]' : 'timestamp,flow_Lpm [L/min],T_in [°C],T_out [°C]'];
    const t0 = Date.UTC(2026, 4, 18, 9, 0, 0);
    const step = 1 / 6; // minutes
    let rise = 11;
    for (let i = 0; i <= 720; i++) {
        const minute = i * step;
        const stage = minute < 10 ? 12 : minute < 35 ? 24 : minute < 50 ? 0 : minute < 80 ? 18 : 30;
        const flow = stage ? stage + 0.3 * (rnd() - 0.5) : 0;
        // The exchanger warms a slower flow more; with the pump off the water
        // standing in it creeps towards the hot side.
        rise += ((stage ? 14 - 0.25 * stage : 20) - rise) * (step / (stage ? 3 : 12));
        const tIn = 40 + 3 * (minute / 120) + 0.15 * (rnd() - 0.5);
        const tOut = tIn + rise + 0.2 * (rnd() - 0.5);
        const stamp = heat ? String(i * 10) : new Date(t0 + i * 10000).toISOString().slice(0, 19).replace('T', ' ');
        const cells = heat
            ? [flow.toFixed(2), ((flow / 60) * 4.186 * (tOut - tIn)).toFixed(3)]
            : [flow.toFixed(2), tIn.toFixed(2), tOut.toFixed(2)];
        lines.push(`${stamp},${cells.join(',')}`);
    }
    return lines.join('\n');
}

// An oven whose set point is stepped up at t = 60 s: the temperature answers
// as a first-order system with a time constant of 90 s, plus sensor noise.
function ovenStepCsv() {
    const rnd = random(31);
    const lines = ['time [s],temperature [°C]'];
    for (let i = 0; i < 1200; i++) {
        const t = i * 0.5;
        const temperature = 22 + (t < 60 ? 0 : 38 * (1 - Math.exp(-(t - 60) / 90))) + 0.5 * (rnd() - 0.5);
        lines.push(`${t.toFixed(1)},${temperature.toFixed(3)}`);
    }
    return lines.join('\n');
}

// A leak test: a vessel is pressurised, settles for a few minutes while the
// gas cools, and then loses about 0.012 bar per minute.
function leakTestCsv() {
    const rnd = random(57);
    const lines = ['time [min],pressure [bar]'];
    for (let i = 0; i <= 720; i++) {
        const t = i / 12;
        const pressure = 7.6 + 0.4 * Math.exp(-t / 3) - 0.012 * t + 0.03 * (rnd() - 0.5);
        lines.push(`${t.toFixed(3)},${pressure.toFixed(4)}`);
    }
    return lines.join('\n');
}

// A process line as its logger writes it, four rows a second, the time in
// seconds since it started: the pressure of a circuit, its flow and the
// current of the pump's motor. From the row
// `eventAt` on, the pressure falls away — a filter clogging — the flow goes
// with it and the motor draws more.
const LINE_HEADER = 'time [s],pressure_bar,flow_m3h,motor_A';
const LINE_CHANNELS = [{ name: 'pressure_bar', unit: 'bar' }, { name: 'flow_m3h', unit: 'm³/h' }, { name: 'motor_A', unit: 'A' }];
function processLine() {
    const rnd = random(77);
    return (i, eventAt = Infinity) => {
        const since = Math.max(0, i - eventAt) / 4; // seconds into the event
        const fall = 1 - Math.exp(-since / 1.6);
        const pressure = 6.2 - 2.4 * fall + 0.25 * Math.sin(i / 9) + 0.12 * (rnd() - 0.5);
        const flow = 12 - 3.6 * fall + 0.4 * Math.sin(i / 14 + 1) + 0.2 * (rnd() - 0.5);
        const current = 9 + 1.9 * fall + 0.3 * Math.sin(i / 6) + 0.15 * (rnd() - 0.5);
        return `${(i / 4).toFixed(2)},${pressure.toFixed(2)},${flow.toFixed(2)},${current.toFixed(2)}`;
    };
}

// Ten seconds of the vibration of a pump's bearing, read by a portable logger
// at 200 Hz in two directions: the running speed (12.5 Hz, 750 rpm) whose
// amplitude breathes slowly, its second harmonic, and noise.
function pumpBearingCsv() {
    const rnd = random(64);
    const lines = ['time [s],vib_x [mm/s],vib_y [mm/s]'];
    for (let i = 0; i < 2000; i++) {
        const t = i / 200;
        const breath = 0.65 + 0.35 * Math.sin(2 * Math.PI * 0.3 * t);
        const x = 3 * breath * Math.sin(2 * Math.PI * 12.5 * t) + 0.9 * Math.sin(2 * Math.PI * 25 * t) + 0.5 * (rnd() - 0.5);
        const y = 1.6 * breath * Math.sin(2 * Math.PI * 12.5 * t + 1.2) + 0.5 * Math.sin(2 * Math.PI * 25 * t + 0.4) + 0.5 * (rnd() - 0.5);
        lines.push(`${t.toFixed(3)},${x.toFixed(3)},${y.toFixed(3)}`);
    }
    return lines.join('\n');
}

// ─── Small helpers ─────────────────────────────────────────────────────────

/** The drop-down list, inside `root`, that offers this value. */
function listWith(root, value) {
    const found = Array.from(root.querySelectorAll('select')).find((s) => Array.from(s.options).some((o) => o.value === value));
    if (!found) throw new Error(`guide: no list offering ${value}`);
    return found;
}

/** Where a data point of a Plotly plot is, in pixels of the frame. */
function plotPoint(gd, x, y) {
    const r = gd.getBoundingClientRect();
    const xa = gd._fullLayout.xaxis;
    const ya = gd._fullLayout.yaxis;
    return [r.left + xa._offset + xa.l2p(xa.d2l(x)), r.top + ya._offset + ya.l2p(ya.d2l(y))];
}

/**
 * The pixel of a longitude and a latitude on the gridded map, so that a demo
 * can point at a place and not at a corner of the drawing area. Like
 * `plotArea`, it mixes the element's rectangle with Plotly's own layout, so it
 * is read with the camera at rest.
 */
function mapPoint(gd, lon, lat) {
    const r = gd.getBoundingClientRect();
    const xa = gd._fullLayout.xaxis;
    const ya = gd._fullLayout.yaxis;
    return [r.left + xa._offset + xa.l2p(lon), r.top + ya._offset + ya.l2p(lat)];
}

/** A point of a plot's drawing area, as fractions of it (0,0 = top left). */
function plotArea(gd, fx, fy) {
    const r = gd.getBoundingClientRect();
    const xa = gd._fullLayout.xaxis;
    const ya = gd._fullLayout.yaxis;
    return [r.left + xa._offset + xa._length * fx, r.top + ya._offset + ya._length * fy];
}

/**
 * Where a time (an x value) is on a plot, at a fraction of the drawing area's
 * height. The value is the axis' own number — seconds, or the milliseconds of
 * a calendar axis as the app counts them — and is placed as such (`l2p`).
 * Plotly's `d2l` must not see it: on a calendar axis it reads a number as a
 * moment of the viewer's clock and shifts it by their time zone, and the demo
 * then dragged its cursors off the edge of the plot anywhere but in UTC.
 */
function plotAt(gd, x, fy = 0.5) {
    const r = gd.getBoundingClientRect();
    const xa = gd._fullLayout.xaxis;
    const ya = gd._fullLayout.yaxis;
    return [r.left + xa._offset + xa.l2p(Number(x)), r.top + ya._offset + ya._length * fy];
}

/** Where the plot area of a plot begins and ends, in client pixels. */
function plotAreaEdges(gd) {
    const xa = gd._fullLayout.xaxis;
    const left = gd.getBoundingClientRect().left + xa._offset;
    return [left, left + xa._length];
}

// How far inside the plot area a range edge on its border is pressed (the
// app grabs an edge within 12 px of it).
const EDGE_PRESS_INSET_PX = 3;

/** The time-series plot of a panel — with an analysis on, the pane that keeps the signal. */
function timePlot(d, panelIndex = 0) {
    return d.app.plotManager.plots.get(d.panel(panelIndex)?.dataset.id)?.div || null;
}

/**
 * Click the entry of a curve in the legend of a plot, which hides the curve
 * (or shows it again), and wait until the plot has done so. Plotly waits a
 * moment after a click, to tell it from a double click.
 */
async function legendClick(d, plot, name) {
    // (the plot is drawn again when a signal joins it: the one on screen now)
    const gd = plot();
    const entry = Array.from(gd.querySelectorAll('.legend .traces'))
        .find((g) => (g.querySelector('.legendtext')?.textContent || '').trim() === name);
    const index = gd.data.findIndex((trace) => trace.name === name);
    if (!entry || index < 0) throw new Error(`guide: no legend entry ${name}`);
    const was = gd.data[index].visible === 'legendonly';
    await d.tap(entry.querySelector('.legendtoggle') || entry, { after: 200 });
    const done = await d.until(() => (plot().data?.find((trace) => trace.name === name)?.visible === 'legendonly') !== was, 4000);
    if (!done) throw new Error(`guide: the legend did not answer for ${name}`);
}

/** True while an analysis of this panel is still computing (its pill is up). */
function computing(d, panelIndex = 0) {
    return !!d.panel(panelIndex)?.querySelector('.analysis-computing-indicator.active');
}

/**
 * Drag an edge of the green stretch an analysis works on ('x1' its start, 'x2'
 * its end) to a time, on the plot. Where the edge is now is read from the
 * field that shows it in the analysis' options.
 */
async function dragRangeEdge(d, key, to, { fy = 0.5, panelIndex = 0 } = {}) {
    const field = d.panel(panelIndex).querySelector(`[data-analysis-range-key="${key}"][data-analysis-range-role="slider"]`);
    if (!field) throw new Error(`guide: no range bound ${key}`);
    const gd = timePlot(d, panelIndex);
    const from = plotAt(gd, Number(field.value), fy);
    // A bound at the start (or the end) of the record is drawn on the border
    // of the plot, and a mouse event carries whole pixels: pressed on the
    // border itself, where the border falls between two pixels (it depends on
    // the fonts), the press lands just outside the plot, which grabs nothing.
    // A few pixels inside, it is still on the line.
    const [left, right] = plotAreaEdges(gd);
    from[0] = Math.min(Math.max(from[0], Math.ceil(left) + EDGE_PRESS_INSET_PX), Math.floor(right) - EDGE_PRESS_INSET_PX);
    await d.drag(from, plotAt(gd, to, fy), { ms: 1100 });
}

/** What a command of the AI answered; one that failed stops the demo. */
function answerOf(answer) {
    if (!answer || answer.ok === false) throw new Error(`guide: a command failed: ${JSON.stringify(answer?.error || answer)}`);
    return answer.result;
}

/** The highest peaks an FFT's summary lists (set_analysis), as { frequency, amplitude }. */
function strongestPeaks(analysis, count) {
    const peaks = analysis?.result?.spectra?.[0]?.peaks || [];
    if (peaks.length < count) throw new Error(`guide: the spectrum has no such peaks: ${JSON.stringify(analysis)?.slice(0, 900)}`);
    return peaks.slice(0, count);
}

/** The highest bin of a daily profile's summary for a kind of day: { bin: '19:00', mean }. */
function highestBin(analysis, category) {
    const profile = analysis?.result?.signals?.find((entry) => entry.category === category)?.profile || [];
    if (!profile.length) throw new Error(`guide: no profile of ${category}: ${JSON.stringify(analysis)?.slice(0, 900)}`);
    return profile.reduce((best, bin) => (bin.mean > best.mean ? bin : best));
}

// The script the Python demo types: the app's designed filter, done again
// with scipy (Butterworth low-pass of order 4 at 1 Hz, run forward from the
// steady state of the first sample, which is what the app's "Steady state"
// start means), and the largest difference from the app's result.
const PYTHON_FILTER_SCRIPT = [
    // (lines short enough for the editor of the demo's frame)
    'from scipy import signal',
    'x = sig["speed"]',
    'sos = signal.butter(4, 1, fs=fs,',
    '                    output="sos")',
    'zi = signal.sosfilt_zi(sos) * x[0]',
    'y, _ = signal.sosfilt(sos, x, zi=zi)',
    'app = sig["speed filtered"]',
    'err = abs(y - app).max()',
    'print(f"max |y - app| = {err:.1e}")',
    '',
].join('\n');

// ─── The chapters ──────────────────────────────────────────────────────────

export const GUIDE_CHAPTERS = [
    {
        id: 'csv-parsing', g: 'import', icon: '▦', est: 30000,
        t: say('Re-read a CSV your way', 'Relire un CSV à votre façon', 'Releer un CSV a su manera', 'Rileggere un CSV a modo tuo', '按你的方式重新解析 CSV'),
        d: say(
            'The app guesses the delimiter, the decimals, the units and the dates of a text file. When it guesses wrong, <b>▦</b> next to the file name opens the same choices again — with a live preview — without reloading the file or losing your plots.',
            'L’application devine le séparateur, les décimales, les unités et les dates d’un fichier texte. Si elle se trompe, <b>▦</b> à côté du nom du fichier rouvre ces choix — avec un aperçu en direct — sans recharger le fichier ni perdre vos graphiques.',
            'La app adivina el separador, los decimales, las unidades y las fechas de un archivo de texto. Si se equivoca, <b>▦</b> junto al nombre del archivo vuelve a abrir esas opciones — con vista previa en vivo — sin recargar el archivo ni perder los gráficos.',
            'L’app indovina separatore, decimali, unità e date di un file di testo. Se sbaglia, <b>▦</b> accanto al nome del file riapre quelle scelte — con anteprima dal vivo — senza ricaricare il file né perdere i grafici.',
            '应用会自动判断文本文件的分隔符、小数点、单位和日期。判断有误时，文件名旁的 <b>▦</b> 可重新打开这些选项（带实时预览），无需重新加载文件，图表也不会丢失。',
        ),
        async setup(d) {
            await d.loadText('logger_march.csv', loggerCsv());
            // The curve is already on a panel, as it would be after a first look.
            d.app.plotManager._handleVariableDrop(d.panel(0).dataset.id, ['power_kW'], d.panel(0), { axis: 'y' });
            await d.until(() => d.$('.layout-panel .js-plotly-plot'), 6000);
        },
        async run(d) {
            d.say(say(
                'Nine days in March… drawn as nine months',
                'Neuf jours de mars… tracés comme neuf mois',
                'Nueve días de marzo… dibujados como nueve meses',
                'Nove giorni di marzo… disegnati come nove mesi',
                '三月的九天……却被画成了九个月',
            ));
            await d.wait(2600);
            d.say(say(
                '<b>03/04</b> was read as 3 April, not March 4',
                '<b>03/04</b> a été lu comme le 3 avril, pas le 4 mars',
                '<b>03/04</b> se leyó como 3 de abril, no 4 de marzo',
                '<b>03/04</b> è stato letto come 3 aprile, non 4 marzo',
                '<b>03/04</b> 被读成了 4 月 3 日，而不是 3 月 4 日',
            ));
            await d.wait(2400);
            const button = d.$('.file-entry.active .file-entry-csv-parsing');
            await d.cam(['#files-section', '#variables-tree'], 1.5, 700);
            d.say(say(
                '<b>▦</b> next to the file: adjust how it is read',
                '<b>▦</b> à côté du fichier : ajuster sa lecture',
                '<b>▦</b> junto al archivo: ajustar cómo se lee',
                '<b>▦</b> accanto al file: regola come viene letto',
                '文件旁的 <b>▦</b>：调整读取方式',
            ));
            await d.tap(button, { after: 200 });
            await d.until(() => d.$('.csv-preview-overlay.show .csv-preview-side'), 6000);
            await d.wait(500);
            const dialog = d.$('.csv-preview-dialog');
            await d.cam(dialog, 1.05, 900);
            d.say(say(
                'The file as it will be read, row by row',
                'Le fichier tel qu’il sera lu, ligne par ligne',
                'El archivo tal como se leerá, fila por fila',
                'Il file come verrà letto, riga per riga',
                '逐行预览文件将被如何读取',
            ));
            await d.wait(2200);
            const order = listWith(dialog, 'MDY');
            await d.reveal(order);
            d.say(say(
                'Date order: <b>month first</b>',
                'Ordre de la date : <b>le mois d’abord</b>',
                'Orden de la fecha: <b>primero el mes</b>',
                'Ordine della data: <b>prima il mese</b>',
                '日期顺序：<b>月在前</b>',
            ));
            await d.choose(order, 'MDY');
            await d.wait(900);
            d.say(say(
                'The preview follows at once',
                'L’aperçu suit aussitôt',
                'La vista previa se actualiza al instante',
                'L’anteprima si aggiorna subito',
                '预览立即更新',
            ));
            await d.move({ sel: '.csv-preview-dialog table tbody tr:nth-child(4) td:nth-child(2)' }).catch(() => {});
            await d.wait(1800);
            await d.tap('.csv-preview-dialog .modal-btn-confirm', { after: 300 });
            await d.until(() => !d.$('.csv-preview-overlay.show'), 6000);
            await d.cam(null, null, 900);
            d.say(say(
                'The dates are right now. <b>⛶</b> fits the view',
                'Les dates sont justes. <b>⛶</b> ajuste la vue',
                'Las fechas ya son correctas. <b>⛶</b> ajusta la vista',
                'Ora le date sono giuste. <b>⛶</b> adatta la vista',
                '日期已正确。<b>⛶</b> 自适应视图',
            ));
            await d.wait(900);
            await d.tap(d.panel(0).querySelector('.panel-autoscale-btn'));
            await d.wait(1500);
            d.say(say(
                'Same plot, right dates — nothing to reload',
                'Même graphique, bonnes dates — rien à recharger',
                'El mismo gráfico, con las fechas correctas — sin recargar nada',
                'Stesso grafico, date giuste — niente da ricaricare',
                '同一张图，日期已正确——无需重新加载',
            ));
            await d.park(600);
            await d.wait(900);
        },
    },

    {
        id: 'time-dashboard', g: 'plots', icon: '▤', est: 32000,
        t: say('Several signals, and the dashboard', 'Plusieurs signaux, et le tableau de bord', 'Varias señales, y el tablero', 'Più segnali, e la dashboard', '多个信号与仪表板'),
        d: say(
            '<b>Ctrl+click</b> in the tree selects several variables, and one drag puts them all on a panel. The <b>plot type</b> button of the panel turns the same signals into a <b>dashboard</b>: a card per signal with its value, the last one or the one at the instant of the slider.',
            '<b>Ctrl+clic</b> dans l’arbre sélectionne plusieurs variables, et un seul glisser les met toutes sur un panneau. Le bouton du <b>type de graphique</b> transforme les mêmes signaux en <b>tableau de bord</b> : une carte par signal avec sa valeur, la dernière ou celle de l’instant du curseur.',
            '<b>Ctrl+clic</b> en el árbol selecciona varias variables, y un solo arrastre las pone todas en un panel. El botón del <b>tipo de gráfico</b> convierte esas mismas señales en un <b>tablero</b>: una tarjeta por señal con su valor, el último o el del instante del deslizador.',
            '<b>Ctrl+clic</b> nell’albero seleziona più variabili, e un solo trascinamento le mette tutte su un pannello. Il pulsante del <b>tipo di grafico</b> trasforma gli stessi segnali in una <b>dashboard</b>: una scheda per segnale con il suo valore, l’ultimo o quello dell’istante del cursore.',
            '在变量树中 <b>Ctrl+点击</b> 可选中多个变量，一次拖动即可全部放到面板上。面板的<b>图表类型</b>按钮能把同样的信号变成<b>仪表板</b>：每个信号一张卡片，显示最新值或滑块所选时刻的值。',
        ),
        async setup(d) {
            await d.loadBundledResult('examples/lorenz-data.js', 'LorenzSystem_res.mat');
        },
        async run(d) {
            const panel = d.panel(0);
            d.say(say(
                '<b>Ctrl+click</b> to select x, y and z…',
                '<b>Ctrl+clic</b> pour sélectionner x, y et z…',
                '<b>Ctrl+clic</b> para seleccionar x, y y z…',
                '<b>Ctrl+clic</b> per selezionare x, y e z…',
                '<b>Ctrl+点击</b> 选中 x、y 和 z……',
            ));
            await d.select(['x', 'y', 'z']);
            d.say(say(
                '…and drag them together',
                '…et glissez-les ensemble',
                '…y arrástrelas juntas',
                '…e trascinale insieme',
                '……然后一起拖动',
            ));
            await d.plot('x', 0, { label: 'x, y, z' });
            await d.until(() => panel.querySelector('.js-plotly-plot'), 5000);
            d.say(say(
                'Three signals against time, in one drag',
                'Trois signaux en fonction du temps, en un seul glisser',
                'Tres señales en función del tiempo, en un solo arrastre',
                'Tre segnali nel tempo, con un solo trascinamento',
                '一次拖动，三个信号随时间变化',
            ));
            await d.wait(2200);

            const typeButton = panel.querySelector('.plot-type-btn');
            await d.cam({ el: typeButton, ax: 0.5 }, 1.6, 700);
            d.say(say(
                'The <b>plot type</b>: what the panel draws',
                'Le <b>type de graphique</b> : ce que dessine le panneau',
                'El <b>tipo de gráfico</b>: qué dibuja el panel',
                'Il <b>tipo di grafico</b>: che cosa disegna il pannello',
                '<b>图表类型</b>：面板绘制什么',
            ));
            await d.wait(900);
            await d.plotType('dashboard');
            await d.cam(null, null, 800);
            d.say(say(
                '<b>Dashboard</b>: a card per signal, with its value',
                '<b>Tableau de bord</b> : une carte par signal, avec sa valeur',
                '<b>Tablero</b>: una tarjeta por señal, con su valor',
                '<b>Dashboard</b>: una scheda per segnale, con il suo valore',
                '<b>仪表板</b>：每个信号一张卡片，显示其数值',
            ));
            await d.until(() => panel.querySelector('.dashboard-card'), 4000);
            await d.wait(2000);

            const slider = panel.querySelector('.dashboard-slider');
            if (slider) {
                d.say(say(
                    'The slider: the values at any instant',
                    'Le curseur : les valeurs à n’importe quel instant',
                    'El deslizador: los valores en cualquier instante',
                    'Il cursore: i valori in qualsiasi istante',
                    '滑块：任意时刻的数值',
                ));
                const lo = Number(slider.min || 0);
                const hi = Number(slider.max || 100);
                await d.slide(slider, lo + (hi - lo) * 0.35, { ms: 2200 });
                await d.wait(1600);
                const latest = panel.querySelector('.dashboard-latest-btn');
                if (latest) {
                    d.say(say(
                        '<b>Latest</b>: back to the last value read',
                        '<b>Dernière</b> : retour à la dernière valeur lue',
                        '<b>Último</b>: vuelve al último valor leído',
                        '<b>Ultimo</b>: torna all’ultimo valore letto',
                        '<b>最新</b>：回到最新读数',
                    ));
                    await d.tap(latest);
                    await d.park(600);
                    await d.wait(1200);
                }
            }
        },
    },

    {
        id: 'phase-plots', g: 'plots', icon: '◎', est: 60000,
        t: say('Phase plots: 2D, 2D+t, 3D, ▶x', 'Plans de phase : 2D, 2D+t, 3D, ▶x', 'Diagramas de fase: 2D, 2D+t, 3D, ▶x', 'Diagrammi di fase: 2D, 2D+t, 3D, ▶x', '相图：2D、2D+t、3D、▶x'),
        d: say(
            'The <b>plot type</b> button also draws signals against each other: one against another <b>2D</b>, the same curve along time <b>2D+t</b>, three signals in space <b>3D</b>, and the state moving with its derivative <b>▶x 2D</b>, <b>▶x 3D</b>. Variables selected with <b>Ctrl+click</b> fill X, Y, Z in the order they were picked.',
            'Le bouton du <b>type de graphique</b> trace aussi des signaux l’un contre l’autre : un en fonction d’un autre <b>2D</b>, la même courbe dans le temps <b>2D+t</b>, trois signaux dans l’espace <b>3D</b>, et l’état qui bouge avec sa dérivée <b>▶x 2D</b>, <b>▶x 3D</b>. Les variables choisies au <b>Ctrl+clic</b> remplissent X, Y, Z dans l’ordre de sélection.',
            'El botón del <b>tipo de gráfico</b> también dibuja señales unas contra otras: una contra otra <b>2D</b>, la misma curva a lo largo del tiempo <b>2D+t</b>, tres señales en el espacio <b>3D</b>, y el estado moviéndose con su derivada <b>▶x 2D</b>, <b>▶x 3D</b>. Las variables elegidas con <b>Ctrl+clic</b> llenan X, Y, Z en el orden en que se eligieron.',
            'Il pulsante del <b>tipo di grafico</b> disegna anche segnali l’uno contro l’altro: uno contro un altro <b>2D</b>, la stessa curva lungo il tempo <b>2D+t</b>, tre segnali nello spazio <b>3D</b>, e lo stato in movimento con la sua derivata <b>▶x 2D</b>, <b>▶x 3D</b>. Le variabili scelte con <b>Ctrl+clic</b> riempiono X, Y, Z nell’ordine in cui sono state scelte.',
            '<b>图表类型</b>按钮还能把信号相互对照绘制：一个对另一个 <b>2D</b>、同一曲线沿时间展开 <b>2D+t</b>、三个信号构成空间曲线 <b>3D</b>，以及状态随其导数运动 <b>▶x 2D</b>、<b>▶x 3D</b>。用 <b>Ctrl+点击</b> 选中的变量按选择顺序填入 X、Y、Z。',
        ),
        async setup(d) {
            await d.loadBundledResult('examples/lorenz-data.js', 'LorenzSystem_res.mat');
        },
        async run(d) {
            const panel = d.panel(0);
            await d.cam({ el: panel.querySelector('.plot-type-btn'), ax: 0.5 }, 1.6, 700);
            d.say(say(
                '<b>Plot type</b> → <b>2D</b>: one signal against another',
                '<b>Type de graphique</b> → <b>2D</b> : un signal en fonction d’un autre',
                '<b>Tipo de gráfico</b> → <b>2D</b>: una señal contra otra',
                '<b>Tipo di grafico</b> → <b>2D</b>: un segnale contro un altro',
                '<b>图表类型</b> → <b>2D</b>：一个信号对另一个信号',
            ));
            await d.plotType('phase2d');
            await d.cam(null, null, 700);
            d.say(say(
                'Select X, then Y — x and z — and drag',
                'Sélectionnez X, puis Y — x et z — et glissez',
                'Elija X y luego Y — x y z — y arrastre',
                'Scegli X, poi Y — x e z — e trascina',
                '先选 X 再选 Y——x 和 z——然后拖动',
            ));
            await d.select(['x', 'z']);
            await d.plot('x', 0, { label: 'x, z' });
            await d.until(() => panel.querySelector('.js-plotly-plot'), 5000);
            d.say(say(
                'The butterfly of the Lorenz attractor',
                'Le papillon de l’attracteur de Lorenz',
                'La mariposa del atractor de Lorenz',
                'La farfalla dell’attrattore di Lorenz',
                '洛伦兹吸引子的“蝴蝶”',
            ));
            await d.wait(2000);

            d.say(say(
                '<b>2D+t</b>: the same curve, unrolled along time',
                '<b>2D+t</b> : la même courbe, déroulée dans le temps',
                '<b>2D+t</b>: la misma curva, desplegada en el tiempo',
                '<b>2D+t</b>: la stessa curva, srotolata nel tempo',
                '<b>2D+t</b>：同一条曲线沿时间展开',
            ));
            await d.plotType('phase2dt');
            await d.cam(null, null, 600);
            await d.plot('x', 0, { label: 'x, z' });
            await d.until(() => panel.querySelector('.js-plotly-plot'), 5000);
            await d.wait(2000);

            d.say(say(
                '<b>3D</b>: three signals — x, y, z',
                '<b>3D</b> : trois signaux — x, y, z',
                '<b>3D</b>: tres señales — x, y, z',
                '<b>3D</b>: tre segnali — x, y, z',
                '<b>3D</b>：三个信号——x、y、z',
            ));
            await d.plotType('phase3d');
            await d.cam(null, null, 600);
            await d.select(['x', 'y', 'z']);
            await d.plot('x', 0, { label: 'x, y, z' });
            await d.until(() => panel.querySelector('.js-plotly-plot'), 5000);
            d.say(say(
                'Drag to turn it around',
                'Glissez pour le faire tourner',
                'Arrastre para girarlo',
                'Trascina per ruotarlo',
                '拖动即可旋转',
            ));
            await d.wait(500);
            const scene = panel.querySelector('.js-plotly-plot');
            await d.drag({ el: scene, ax: 0.42, ay: 0.55 }, [{ el: scene, ax: 0.62, ay: 0.5 }], { ms: 1400 });
            await d.wait(1000);

            d.say(say(
                '<b>▶x 3D</b>: the state moving, with its derivative',
                '<b>▶x 3D</b> : l’état qui bouge, avec sa dérivée',
                '<b>▶x 3D</b>: el estado en movimiento, con su derivada',
                '<b>▶x 3D</b>: lo stato in movimento, con la sua derivata',
                '<b>▶x 3D</b>：运动中的状态及其导数',
            ));
            await d.plotType('state-anim-3');
            await d.cam(null, null, 600);
            await d.plot('x', 0, { label: 'x, y, z' });
            await d.until(() => panel.querySelector('.js-plotly-plot'), 5000);
            await d.wait(600);
            const play = panel.querySelector('.sa-play-btn');
            if (play) {
                d.say(say(
                    '<b>▶</b> plays the trajectory: <b>ẋ</b> is the arrow',
                    '<b>▶</b> joue la trajectoire : <b>ẋ</b> est la flèche',
                    '<b>▶</b> reproduce la trayectoria: <b>ẋ</b> es la flecha',
                    '<b>▶</b> riproduce la traiettoria: <b>ẋ</b> è la freccia',
                    '<b>▶</b> 播放轨迹：箭头即 <b>ẋ</b>',
                ));
                await d.tap(play);
            }
            await d.cam(panel.querySelector('.js-plotly-plot') || panel, 1.35, 900);
            await d.wait(3600);
        },
    },
    {
        id: 'data-tools', g: 'signals', icon: '⚒', est: 48000,
        t: say('Data tools: clean, filter, differentiate', 'Outils de données : nettoyer, filtrer, dériver', 'Herramientas de datos: limpiar, filtrar, derivar', 'Strumenti dati: pulire, filtrare, derivare', '数据工具：清理、滤波、求导'),
        d: say(
            'The <b>Data tools</b> of the side panel make new signals out of the ones in the file: take the spikes out, filter the noise with a designed low-pass, differentiate, integrate, resample… Each tool previews its result on the plot before it is created, and every result is a signal like any other — the next tool can start from it, and a click on its legend entry hides it.',
            'Les <b>Outils de données</b> du panneau latéral créent de nouveaux signaux à partir de ceux du fichier : retirer les pics, filtrer le bruit avec un passe-bas calculé, dériver, intégrer, rééchantillonner… Chaque outil montre un aperçu de son résultat sur le graphique avant de le créer, et chaque résultat est un signal comme les autres — l’outil suivant peut en partir, et un clic sur son entrée de légende le masque.',
            'Las <b>Herramientas de datos</b> del panel lateral crean señales nuevas a partir de las del archivo: quitar los picos, filtrar el ruido con un pasa bajos diseñado, derivar, integrar, remuestrear… Cada herramienta muestra una vista previa de su resultado en el gráfico antes de crearlo, y cada resultado es una señal como cualquier otra — la siguiente herramienta puede partir de ella, y un clic en su entrada de la leyenda la oculta.',
            'Gli <b>Strumenti dati</b> del pannello laterale creano nuovi segnali da quelli del file: togliere i picchi, filtrare il rumore con un passa-basso progettato, derivare, integrare, ricampionare… Ogni strumento mostra un’anteprima del risultato sul grafico prima di crearlo, e ogni risultato è un segnale come gli altri — lo strumento successivo può partire da lì, e un clic sulla sua voce di legenda lo nasconde.',
            '侧栏的<b>数据工具</b>用文件里的信号生成新信号：去掉尖峰、用设计好的低通滤除噪声、求导、积分、重采样……每个工具在创建前都会在图上预览结果，而每个结果都和普通信号一样——下一个工具可以接着用它，点击它的图例项即可隐藏。',
        ),
        async setup(d) {
            await d.loadText('shaft_speed.csv', shaftSpeedCsv());
            // The measured signal is already on a panel, as after a first look.
            d.app.plotManager._handleVariableDrop(d.panel(0).dataset.id, ['speed'], d.panel(0), { axis: 'y' });
            await d.until(() => d.$('.layout-panel .js-plotly-plot')?._fullLayout, 6000);
        },
        async run(d) {
            const tools = d.$('.data-tools-section');
            const source = d.$('#outlier-variable');
            const createAndPlot = d.$('#data-tool-create-plot');
            // (the list of transformations under the tools: one row per signal made)
            const made = () => d.$$('#data-tool-table .data-tool-row').length;
            // A tool is opened by its tile; its form opens on the signal to pick.
            const open = async (tool) => {
                await d.reveal(tools);
                await d.cam(tools, 1.5, 700);
                await d.tap(`.data-tool-tile[data-tool="${tool}"]`, { after: 200 });
                const opened = await d.until(() => d.$('#data-tool-select').value === tool && source.getClientRects().length, 4000);
                if (!opened) throw new Error(`guide: the data tool ${tool} did not open`);
                await d.reveal(source);
                await d.cam(tools, 1.5, 500);
            };
            // The signal the tool before this one made is the last of the list.
            const pickLast = async () => {
                await d.choose(source, source.options[source.options.length - 1].value, { after: 300 });
            };
            // Create and plot: the result joins the others on the panel, and the
            // gallery of tools comes back.
            const create = async () => {
                const before = made();
                await d.reveal(createAndPlot);
                await d.tap(createAndPlot, { after: 200 });
                const created = await d.until(() => d.$('#data-tool-select').value === '' && made() > before, 8000);
                if (!created) throw new Error('guide: the data tool did not create its signal');
            };

            d.say(say(
                'A shaft speed from an encoder: noise, and a few spikes',
                'La vitesse d’un arbre lue par un codeur : du bruit, et quelques pics',
                'La velocidad de un eje leída por un encoder: ruido, y algunos picos',
                'La velocità di un albero letta da un encoder: rumore, e qualche picco',
                '编码器测得的轴转速：有噪声，还有几个尖峰',
            ));
            await d.wait(1800);

            // ── Remove outliers ──
            d.say(say(
                '<b>Data tools</b> → <b>Remove outliers</b>',
                '<b>Outils de données</b> → <b>Supprimer les valeurs aberrantes</b>',
                '<b>Herramientas de datos</b> → <b>Eliminar valores atípicos</b>',
                '<b>Strumenti dati</b> → <b>Rimuovi valori anomali</b>',
                '<b>数据工具</b> → <b>去除离群值</b>',
            ));
            await open('removeOutliers');
            await d.choose(source, 'speed', { after: 300 });
            const interpolate = d.$('#outlier-replacement-wrap input[value="interpolate"]');
            await d.reveal(interpolate);
            d.say(say(
                '<b>Interpolate</b>: each spike is replaced, not left as a gap',
                '<b>Interpoler</b> : chaque pic est remplacé, sans laisser de trou',
                '<b>Interpolar</b>: cada pico se reemplaza, sin dejar un hueco',
                '<b>Interpola</b>: ogni picco viene sostituito, senza lasciare un buco',
                '<b>插值</b>：每个尖峰都被替换，不留空缺',
            ));
            await d.tap(interpolate, { after: 300 });
            await d.cam(null, null, 800);
            d.say(say(
                'The dashed curve is the preview: the spikes are gone',
                'La courbe en tirets est l’aperçu : les pics ont disparu',
                'La curva de trazos es la vista previa: los picos desaparecieron',
                'La curva tratteggiata è l’anteprima: i picchi sono spariti',
                '虚线是预览：尖峰不见了',
            ));
            await d.wait(1200);
            await create();
            const gd = () => d.$('.layout-panel .js-plotly-plot');
            d.say(say(
                'Click a legend entry to hide a curve: the raw signal goes',
                'Cliquez sur une entrée de la légende pour masquer une courbe : le signal brut s’efface',
                'Haga clic en una entrada de la leyenda para ocultar una curva: la señal original desaparece',
                'Fai clic su una voce della legenda per nascondere una curva: il segnale grezzo sparisce',
                '点击图例中的一项即可隐藏曲线：原始信号消失',
            ));
            await legendClick(d, gd, 'speed');
            await d.park(500);
            await d.wait(1400);

            // ── A designed low-pass ──
            d.say(say(
                '<b>Filter</b>, on the signal just made',
                '<b>Filtre</b>, sur le signal qui vient d’être créé',
                '<b>Filtro</b>, sobre la señal recién creada',
                '<b>Filtro</b>, sul segnale appena creato',
                '<b>滤波器</b>，作用在刚生成的信号上',
            ));
            await open('filter');
            await pickLast();
            const cutoff = d.$('#filter-design-cutoff');
            await d.reveal(cutoff);
            d.say(say(
                'A <b>Low-pass</b> is designed from its cut-off frequency: 1 Hz',
                'Un <b>Passe-bas</b> est calculé à partir de sa fréquence de coupure : 1 Hz',
                'Un <b>Pasa bajos</b> se diseña a partir de su frecuencia de corte: 1 Hz',
                'Un <b>Passa-basso</b> si progetta dalla sua frequenza di taglio: 1 Hz',
                '<b>低通</b>滤波器由截止频率设计：1 Hz',
            ));
            await d.type(cutoff, '1');
            await d.cam(null, null, 800);
            await d.wait(1200);
            await create();
            d.say(say(
                'Hide the unfiltered one too: the filtered speed alone',
                'Masquez aussi la non filtrée : la vitesse filtrée seule',
                'Oculte también la no filtrada: la velocidad filtrada sola',
                'Nascondi anche quella non filtrata: la velocità filtrata da sola',
                '把未滤波的也隐藏：只留下滤波后的转速',
            ));
            await legendClick(d, gd, 'speed no_outliers');
            await d.park(500);
            await d.wait(1400);

            // ── Its derivative ──
            d.say(say(
                '<b>Derivative</b> of the filtered speed: the acceleration',
                '<b>Dérivée</b> de la vitesse filtrée : l’accélération',
                '<b>Derivada</b> de la velocidad filtrada: la aceleración',
                '<b>Derivata</b> della velocità filtrata: l’accelerazione',
                '对滤波后的转速求<b>导数</b>：得到加速度',
            ));
            await open('derivative');
            await pickLast();
            await d.type('#outlier-output-name', 'acceleration', { enter: false, speed: 60 });
            await d.cam(null, null, 800);
            await create();
            d.say(say(
                'The filtered speed and its derivative — three tools in a chain',
                'La vitesse filtrée et sa dérivée — trois outils à la chaîne',
                'La velocidad filtrada y su derivada — tres herramientas en cadena',
                'La velocità filtrata e la sua derivata — tre strumenti in catena',
                '滤波后的转速及其导数——三个工具串联而成',
            ));
            await d.park();
            await d.wait(2400);
        },
    },

    {
        id: 'remove-outliers', g: 'signals', icon: '✂', est: 46000,
        t: say('Remove outliers: automatically or by hand', 'Supprimer les valeurs aberrantes : automatiquement ou à la main', 'Eliminar valores atípicos: automáticamente o a mano', 'Rimuovere i valori anomali: in automatico o a mano', '去除离群值：自动或手动'),
        d: say(
            '<b>Data tools → Remove outliers</b> takes out the samples that do not belong to a signal, in three ways: <b>Spike/dropout</b> finds short excursions against a moving median (the sensitivity goes from 1 to 20), <b>Hard bounds</b> takes out what lies beyond a value the quantity cannot reach, and <b>Manual</b> lets you pick the points on the plot — a rectangle around them, Alt+drag to take some out, a click to select or take out one. The samples taken out become NaN or the line between their neighbours.',
            '<b>Outils de données → Supprimer les valeurs aberrantes</b> retire les échantillons qui n’appartiennent pas au signal, de trois façons : <b>Pic/dropout</b> trouve les écarts brefs par rapport à une médiane glissante (la sensibilité va de 1 à 20), <b>Bornes strictes</b> retire ce qui dépasse une valeur que la grandeur ne peut pas atteindre, et <b>Manuelle</b> permet de choisir les points sur le graphique — un rectangle autour, Alt+glisser pour en retirer, un clic pour en sélectionner ou en retirer un. Les échantillons retirés deviennent NaN ou la droite entre leurs voisins.',
            '<b>Herramientas de datos → Eliminar valores atípicos</b> quita las muestras que no pertenecen a la señal, de tres maneras: <b>Pico/dropout</b> encuentra desvíos breves frente a una mediana móvil (la sensibilidad va de 1 a 20), <b>Límites duros</b> quita lo que pasa de un valor que la magnitud no puede alcanzar, y <b>Manual</b> deja elegir los puntos en el gráfico — un rectángulo alrededor, Alt+arrastrar para quitar algunos, un clic para seleccionar o quitar uno. Las muestras quitadas pasan a NaN o a la recta entre sus vecinas.',
            '<b>Strumenti dati → Rimuovi valori anomali</b> toglie i campioni che non appartengono al segnale, in tre modi: <b>Picco/dropout</b> trova le escursioni brevi rispetto a una mediana mobile (la sensibilità va da 1 a 20), <b>Limiti rigidi</b> toglie ciò che supera un valore che la grandezza non può raggiungere, e <b>Manuale</b> permette di scegliere i punti sul grafico — un rettangolo attorno, Alt+trascina per toglierne alcuni, un clic per selezionarne o toglierne uno. I campioni tolti diventano NaN o la retta tra i vicini.',
            '<b>数据工具 → 去除离群值</b>用三种方式去掉不属于信号的样本：<b>尖峰/掉点</b>相对于滑动中位数寻找短暂偏离（灵敏度从 1 到 20），<b>硬边界</b>去掉超出该物理量不可能达到的数值，<b>手动</b>则可在图上选取点——围绕它们拖出矩形，按住 Alt 拖动可移出部分点，单击可选中或移出单个点。去掉的样本变为 NaN 或其相邻点之间的直线。',
        ),
        async setup(d) {
            await d.loadText('pendulum_logger.csv', pendulumLoggerCsv());
            d.app.plotManager._handleVariableDrop(d.panel(0).dataset.id, ['angle'], d.panel(0), { axis: 'y' });
            await d.until(() => d.$('.layout-panel .js-plotly-plot')?._fullLayout, 6000);
        },
        async run(d) {
            const tools = d.$('.data-tools-section');
            const source = d.$('#outlier-variable');
            const method = d.$('#outlier-method');
            const gd = () => timePlot(d);
            const app = d.app;
            const preview = () => !!app.plotManager.files.values().next().value?.data?.variables?.__dataToolPreview__;
            // The rows at the glitch: its time, and the sample after it.
            const data = [...app.plotManager.files.values()][0].data;
            const times = data.variables[data.metadata.timeName].data;
            const angle = data.variables.angle.data;
            const glitchRow = Array.from(angle).findIndex((v, i) => v === 0 && times[i] > 30);
            const tg = times[glitchRow];
            const next = { t: times[glitchRow + 2], v: angle[glitchRow + 2] };

            d.say(say(
                'A pendulum’s angle: two spikes, a stuck sensor, and a glitch hidden in a swing',
                'L’angle d’un pendule : deux pics, un capteur bloqué, et un défaut caché dans une oscillation',
                'El ángulo de un péndulo: dos picos, un sensor trabado y un glitch escondido en una oscilación',
                'L’angolo di un pendolo: due picchi, un sensore bloccato e un difetto nascosto in un’oscillazione',
                '摆的角度：两个尖峰、一段卡住的传感器读数，以及藏在摆动中的一个毛刺',
            ));
            await d.wait(1800);

            await d.reveal(tools);
            await d.cam(tools, 1.5, 700);
            await d.tap('.data-tool-tile[data-tool="removeOutliers"]', { after: 200 });
            if (!await d.until(() => d.$('#data-tool-select').value === 'removeOutliers' && source.getClientRects().length, 4000)) {
                throw new Error('guide: Remove outliers did not open');
            }
            await d.choose(source, 'angle', { after: 300 });

            // ── 1. Spike/dropout ──
            d.say(say(
                '1 · <b>Spike/dropout</b>: short excursions against a moving median',
                '1 · <b>Pic/dropout</b> : les écarts brefs par rapport à une médiane glissante',
                '1 · <b>Pico/dropout</b>: desvíos breves frente a una mediana móvil',
                '1 · <b>Picco/dropout</b>: escursioni brevi rispetto a una mediana mobile',
                '1 · <b>尖峰/掉点</b>：相对于滑动中位数的短暂偏离',
            ));
            const slider = d.$('#outlier-spike-sensitivity');
            await d.reveal(slider);
            await d.slide(slider, 10, { ms: 1000 });
            await d.until(preview, 4000);
            await d.cam(null, null, 800);
            d.say(say(
                'Sensitivity 10: the spikes and the stuck bursts are gone from the preview',
                'Sensibilité 10 : les pics et les blocages ont disparu de l’aperçu',
                'Sensibilidad 10: los picos y las rachas trabadas desaparecen de la vista previa',
                'Sensibilità 10: i picchi e i blocchi spariscono dall’anteprima',
                '灵敏度 10：尖峰和卡住的读数都从预览中消失了',
            ));
            await d.wait(1800);

            // ── 2. Hard bounds ──
            await d.cam(tools, 1.5, 600);
            d.say(say(
                '2 · <b>Hard bounds</b>: what no swing can reach',
                '2 · <b>Bornes strictes</b> : ce qu’aucune oscillation ne peut atteindre',
                '2 · <b>Límites duros</b>: lo que ninguna oscilación puede alcanzar',
                '2 · <b>Limiti rigidi</b>: ciò che nessuna oscillazione può raggiungere',
                '2 · <b>硬边界</b>：任何摆动都达不到的数值',
            ));
            await d.choose(method, 'bounds', { after: 300 });
            const upper = d.$('#outlier-upper-bound');
            await d.reveal(upper);
            await d.type(upper, '90');
            await d.cam(null, null, 800);
            d.say(say(
                'Above 90°: the stuck sensor (180°) is taken out',
                'Au-dessus de 90° : le capteur bloqué (180°) est retiré',
                'Por encima de 90°: se quita el sensor trabado (180°)',
                'Sopra 90°: il sensore bloccato (180°) viene tolto',
                '高于 90°：卡住的传感器读数（180°）被去掉',
            ));
            await d.wait(1800);

            // ── 3. By hand ──
            d.say(say(
                'At 31.3 s a sample reads 0° inside a swing: neither method sees it. Zoom on it',
                'À 31,3 s un échantillon vaut 0° au milieu d’une oscillation : aucune méthode ne le voit. Zoomez dessus',
                'A los 31,3 s una muestra vale 0° en medio de una oscilación: ningún método la ve. Haga zoom',
                'A 31,3 s un campione vale 0° nel mezzo di un’oscillazione: nessun metodo lo vede. Zooma',
                '在 31.3 秒处，一个样本在摆动中读数为 0°：两种方法都没发现它。放大查看',
            ));
            // (a box zoom: the gesture Plotly draws itself, which a demo's
            // made-up pointer cannot start, so the view is set as it would set it)
            await d.cam(gd(), 1.2, 600);
            await d.W.Plotly.relayout(gd(), { 'xaxis.range': [tg - 0.3, tg + 0.3], 'yaxis.range': [-32, 28] });
            if (!await d.until(() => gd()._fullLayout.xaxis.range[1] - gd()._fullLayout.xaxis.range[0] < 1, 4000)) {
                throw new Error('guide: the plot did not zoom');
            }
            await d.wait(900);
            await d.cam(tools, 1.5, 600);
            d.say(say(
                '3 · <b>Manual</b>: the points are picked on the plot (the samples are shown)',
                '3 · <b>Manuelle</b> : les points se choisissent sur le graphique (les échantillons sont affichés)',
                '3 · <b>Manual</b>: los puntos se eligen en el gráfico (se muestran las muestras)',
                '3 · <b>Manuale</b>: i punti si scelgono sul grafico (i campioni sono mostrati)',
                '3 · <b>手动</b>：在图上选取点（会显示采样点）',
            ));
            await d.choose(method, 'manual', { after: 300 });
            const panelId = d.panel(0).dataset.id;
            if (!await d.until(() => app.plotManager.plots.get(panelId)?.showSamples && gd()?._fullLayout?.xaxis?._length, 6000)) {
                throw new Error('guide: Manual did not show the samples');
            }
            await d.wait(500);
            await d.cam(null, null, 700);
            d.say(say(
                'Drag a rectangle around the glitch: it is selected, ringed in red',
                'Tracez un rectangle autour du défaut : il est sélectionné, entouré de rouge',
                'Arrastre un rectángulo alrededor del glitch: queda seleccionado, con un anillo rojo',
                'Trascina un rettangolo attorno al difetto: viene selezionato, cerchiato in rosso',
                '围绕毛刺拖出一个矩形：它被选中，并以红圈标出',
            ));
            await d.drag(plotPoint(gd(), tg - 0.03, 5), plotPoint(gd(), tg + 0.03, -5), { ms: 900 });
            if (!await d.until(() => app._outlierManualOps?.length === 1 && gd().querySelectorAll('.outlier-manual-ring').length === 1, 4000)) {
                throw new Error('guide: the rectangle did not select the glitch');
            }
            await d.wait(1400);
            d.say(say(
                'A click on a point selects it too… and a second click takes it out (Alt+drag takes out a rectangle)',
                'Un clic sur un point le sélectionne aussi… et un second clic le retire (Alt+glisser retire un rectangle)',
                'Un clic en un punto también lo selecciona… y un segundo clic lo quita (Alt+arrastrar quita un rectángulo)',
                'Un clic su un punto lo seleziona… e un secondo clic lo toglie (Alt+trascina toglie un rettangolo)',
                '单击某个点也能选中它……再单击一次即可移出（按住 Alt 拖动可移出一个矩形区域）',
            ));
            await d.tap(plotPoint(gd(), next.t, next.v), { after: 500 });
            if (!await d.until(() => gd().querySelectorAll('.outlier-manual-ring').length === 2, 3000)) throw new Error('guide: the click did not select the point');
            await d.wait(700);
            await d.tap(plotPoint(gd(), next.t, next.v), { after: 500 });
            if (!await d.until(() => gd().querySelectorAll('.outlier-manual-ring').length === 1, 3000)) throw new Error('guide: the second click did not take the point out');
            await d.wait(600);

            await d.cam(tools, 1.5, 600);
            const interpolate = d.$('#outlier-replacement-wrap input[value="interpolate"]');
            await d.reveal(interpolate);
            d.say(say(
                '<b>Interpolate</b>, then <b>Create and plot</b>: the glitch is bridged',
                '<b>Interpoler</b>, puis <b>Créer et tracer</b> : le défaut est comblé',
                '<b>Interpolar</b>, y luego <b>Crear y graficar</b>: el glitch queda salvado',
                '<b>Interpola</b>, poi <b>Crea e traccia</b>: il difetto viene colmato',
                '<b>插值</b>，然后<b>创建并绘图</b>：毛刺被补平',
            ));
            await d.tap(interpolate, { after: 300 });
            const createAndPlot = d.$('#data-tool-create-plot');
            await d.reveal(createAndPlot);
            const made = () => d.$$('#data-tool-table .data-tool-row').length;
            const count = made();
            await d.tap(createAndPlot, { after: 200 });
            if (!await d.until(() => d.$('#data-tool-select').value === '' && made() > count, 8000)) {
                throw new Error('guide: Remove outliers did not create its signal');
            }
            // (the plot drawn again with the new signal keeps its time window,
            // and fits the values: back to the swing)
            await d.until(() => gd()?._fullLayout?.yaxis?._length, 4000);
            await d.W.Plotly.relayout(gd(), { 'xaxis.range': [tg - 0.3, tg + 0.3], 'yaxis.range': [-32, 28] });
            await d.cam(null, null, 800);
            d.say(say(
                'The new signal follows the swing; the raw one keeps its glitch',
                'Le nouveau signal suit l’oscillation ; le signal brut garde son défaut',
                'La señal nueva sigue la oscilación; la original conserva su glitch',
                'Il nuovo segnale segue l’oscillazione; quello grezzo conserva il difetto',
                '新信号沿着摆动走；原始信号仍保留毛刺',
            ));
            await d.park();
            await d.wait(2400);
        },
    },

    {
        id: 'derived-variables', g: 'signals', icon: 'ƒ', est: 35000,
        t: say('Derived variables: a formula of signals', 'Variables dérivées : une formule de signaux', 'Variables derivadas: una fórmula de señales', 'Variabili derivate: una formula di segnali', '派生变量：用信号写公式'),
        d: say(
            '<b>New variable…</b> in the side panel computes a signal from the others with a formula: here the heat flow of a thermal loop, <b>flow × heat capacity × temperature difference</b>. The names of the signals are offered as you type, and the new variable is plotted, filtered and analysed like a measured one.',
            '<b>Nouvelle variable…</b> dans le panneau latéral calcule un signal à partir des autres avec une formule : ici le flux de chaleur d’une boucle thermique, <b>débit × capacité thermique × écart de température</b>. Les noms des signaux sont proposés pendant la frappe, et la nouvelle variable se trace, se filtre et s’analyse comme une mesure.',
            '<b>Nueva variable…</b> en el panel lateral calcula una señal a partir de las otras con una fórmula: aquí el flujo de calor de un lazo térmico, <b>caudal × capacidad calorífica × diferencia de temperatura</b>. Los nombres de las señales se ofrecen mientras escribe, y la nueva variable se grafica, se filtra y se analiza como una medida.',
            '<b>Nuova variabile…</b> nel pannello laterale calcola un segnale dagli altri con una formula: qui il flusso di calore di un circuito termico, <b>portata × capacità termica × differenza di temperatura</b>. I nomi dei segnali vengono proposti mentre scrivi, e la nuova variabile si traccia, si filtra e si analizza come una misura.',
            '侧栏的<b>新建变量…</b>用公式由其他信号算出一个新信号：这里是热力回路的热流量，<b>流量 × 比热容 × 温差</b>。输入时会提示信号名，新变量可以像实测信号一样绘图、滤波和分析。',
        ),
        async setup(d) {
            await d.loadText('thermal_loop.csv', thermalLoopCsv());
        },
        async run(d) {
            const suggestion = (name) => d.$$('#derived-suggestions .derived-suggestion')
                .find((e) => e.dataset.suggestionName === name && e.getClientRects().length);
            d.say(say(
                'A thermal loop: the flow, the inlet and the outlet temperature',
                'Une boucle thermique : le débit, la température d’entrée et de sortie',
                'Un lazo térmico: el caudal, la temperatura de entrada y la de salida',
                'Un circuito termico: la portata, la temperatura di ingresso e di uscita',
                '一个热力回路：流量、进口温度和出口温度',
            ));
            await d.select(['flow_Lpm', 'T_in', 'T_out']);
            await d.plot('flow_Lpm', 0, { label: 'flow_Lpm, T_in, T_out' });
            await d.until(() => d.panel(0).querySelector('.js-plotly-plot')?._fullLayout, 5000);
            await d.wait(1600);

            const section = d.$('.derived-section');
            await d.reveal(section);
            await d.cam(section, 1.5, 700);
            d.say(say(
                '<b>New variable…</b>: a name, and a formula',
                '<b>Nouvelle variable…</b> : un nom, et une formule',
                '<b>Nueva variable…</b>: un nombre y una fórmula',
                '<b>Nuova variabile…</b>: un nome e una formula',
                '<b>新建变量…</b>：一个名字，一个公式',
            ));
            await d.tap('#derived-toggle', { after: 300 });
            await d.until(() => d.$('#derived-name').getClientRects().length, 3000);
            await d.reveal('#derived-create');
            await d.cam(section, 1.5, 500);
            await d.type('#derived-name', 'heat_kW', { enter: false, speed: 70 });

            d.say(say(
                'Type a few letters: the signals of the file are offered',
                'Tapez quelques lettres : les signaux du fichier sont proposés',
                'Escriba unas letras: se ofrecen las señales del archivo',
                'Scrivi qualche lettera: vengono proposti i segnali del file',
                '输入几个字母：文件里的信号就会被提示出来',
            ));
            await d.type('#derived-formula', 'flo', { enter: false, change: false, speed: 160 });
            if (!await d.until(() => suggestion('flow_Lpm'), 3000)) throw new Error('guide: the formula field did not offer flow_Lpm');
            await d.wait(500);
            await d.tap(suggestion('flow_Lpm'), { after: 400 });
            d.say(say(
                'Heat flow in kW: flow × heat capacity × temperature difference',
                'Flux de chaleur en kW : débit × capacité thermique × écart de température',
                'Flujo de calor en kW: caudal × capacidad calorífica × diferencia de temperatura',
                'Flusso di calore in kW: portata × capacità termica × differenza di temperatura',
                '热流量（kW）：流量 × 比热容 × 温差',
            ));
            await d.type('#derived-formula', ' / 60 * 4.186 * (T_out - T_in)', { append: true, enter: false, change: false, speed: 75 });
            await d.wait(900);
            await d.tap('#derived-create', { after: 300 });
            if (!await d.until(() => d.app.plotManager.data?.variables?.heat_kW, 6000)) throw new Error('guide: heat_kW was not created');

            await d.cam(null, null, 800);
            const split = d.panel(0).querySelectorAll('.layout-panel-toolbar > .layout-toolbar-btn')[2];
            d.say(say(
                '<b>▼</b> splits the panel: <b>heat_kW</b> under the measurements',
                '<b>▼</b> divise le panneau : <b>heat_kW</b> sous les mesures',
                '<b>▼</b> divide el panel: <b>heat_kW</b> bajo las medidas',
                '<b>▼</b> divide il pannello: <b>heat_kW</b> sotto le misure',
                '<b>▼</b>拆分面板：把 <b>heat_kW</b> 放在实测信号下方',
            ));
            await d.tap(split);
            await d.until(() => d.panels().length === 2, 3000);
            // (the three measurements are still selected: only the new one is dragged)
            const row = await d.variable('heat_kW');
            await d.tap({ el: row.querySelector('.tree-label') || row }, { after: 200 });
            await d.plot('heat_kW', 1);
            if (!await d.until(() => d.panel(1).querySelector('.js-plotly-plot')?._fullLayout, 6000)) throw new Error('guide: heat_kW was not plotted');
            await d.wait(600);

            const heat = d.panel(1).querySelector('.js-plotly-plot');
            d.say(say(
                'It jumps with every pump stage, then settles as the outlet follows',
                'Il saute à chaque palier de la pompe, puis se stabilise quand la sortie suit',
                'Salta con cada etapa de la bomba y luego se estabiliza cuando la salida la sigue',
                'Salta a ogni stadio della pompa, poi si assesta quando l’uscita segue',
                '水泵每换一档它就跳变，随后随出口温度稳定下来',
            ));
            await d.move(plotArea(heat, 0.1, 0.35));
            await d.move(plotArea(heat, 0.2, 0.3), 900);
            await d.wait(1500);
            d.say(say(
                'Pump off: no flow, so the heat flow reads zero',
                'Pompe arrêtée : pas de débit, donc un flux de chaleur nul',
                'Bomba apagada: sin caudal, el flujo de calor marca cero',
                'Pompa ferma: nessuna portata, quindi il flusso di calore è zero',
                '水泵停机：没有流量，热流量就是零',
            ));
            await d.move(plotArea(heat, 0.35, 0.85), 900);
            await d.wait(2200);
        },
    },

    {
        id: 'create-data', g: 'signals', icon: '✎', est: 40000,
        t: say('Create data: signals for the FFT', 'Créer des données : des signaux pour la FFT', 'Crear datos: señales para la FFT', 'Crea dati: segnali per la FFT', '创建数据：供 FFT 分析的信号'),
        d: say(
            '<b>Create data</b>, on the welcome screen and in the ☰ menu, makes a dataset in the app, with no file: choose a shape, move its controls, set the time axis — a sampling frequency and a duration — and press <b>Create</b>. It opens like a file, so every plot and analysis works on it: here the FFT finds the two tones that were put in. Synthetic data, for learning the analyses.',
            '<b>Créer des données</b>, sur l’écran d’accueil et dans le menu ☰, fabrique un jeu de données dans l’application, sans fichier : choisissez une forme, réglez ses commandes, fixez l’axe du temps — une fréquence d’échantillonnage et une durée — et appuyez sur <b>Créer</b>. Il s’ouvre comme un fichier, donc tous les tracés et analyses s’y appliquent : ici la FFT retrouve les deux tons qu’on y a mis. Des données synthétiques, pour apprendre les analyses.',
            '<b>Crear datos</b>, en la pantalla de inicio y en el menú ☰, genera un conjunto de datos en la aplicación, sin archivo: elija una forma, mueva sus controles, fije el eje de tiempo — una frecuencia de muestreo y una duración — y pulse <b>Crear</b>. Se abre como un archivo, así que todos los gráficos y análisis funcionan con él: aquí la FFT encuentra los dos tonos que se pusieron. Datos sintéticos, para aprender los análisis.',
            '<b>Crea dati</b>, nella schermata iniziale e nel menu ☰, genera un set di dati nell’applicazione, senza file: scegli una forma, muovi i suoi controlli, imposta l’asse del tempo — una frequenza di campionamento e una durata — e premi <b>Crea</b>. Si apre come un file, quindi ogni grafico e analisi funziona su di esso: qui la FFT ritrova i due toni inseriti. Dati sintetici, per imparare le analisi.',
            '<b>创建数据</b>（在欢迎界面和 ☰ 菜单中）无需文件即可在应用内生成数据集：选择一种形状，调节其控件，设定时间轴——采样频率和时长——然后点击<b>创建</b>。它像文件一样打开，因此所有图表和分析都可用：这里 FFT 找出了放进去的两个频率。这些是用于学习分析方法的合成数据。',
        ),
        async run(d) {
            const page = () => d.$('.create-data-page');
            // The preview has caught up with the page.
            const previewed = () => { const state = d.app._createData; return !!state && !state.pending && !!state.results; };
            d.say(say(
                'No file at hand? <b>Create data</b>',
                'Pas de fichier sous la main ? <b>Créer des données</b>',
                '¿Sin archivo a mano? <b>Crear datos</b>',
                'Nessun file a portata di mano? <b>Crea dati</b>',
                '手头没有文件？<b>创建数据</b>',
            ));
            await d.wait(900);
            await d.tap('#welcome-create-btn');
            await d.until(() => page(), 5000);
            await d.wait(700);
            d.say(say(
                'Choose a shape: a <b>sum of tones</b>',
                'Choisissez une forme : une <b>somme de tons</b>',
                'Elija una forma: una <b>suma de tonos</b>',
                'Scegli una forma: una <b>somma di toni</b>',
                '选择一种形状：<b>多频叠加</b>',
            ));
            await d.tap('.create-data-card[data-card="tones"]');
            // The same noise at every run of the demo.
            d.app._createDataSetSeed(20261129);
            await d.until(previewed, 5000);
            await d.wait(1300);
            const noise = d.$('.create-data-controls .create-data-control[data-param="noise"] .create-data-slider');
            await d.reveal(noise);
            d.say(say(
                '50 Hz and 120 Hz… and some <b>noise</b>',
                '50 Hz et 120 Hz… et du <b>bruit</b>',
                '50 Hz y 120 Hz… y algo de <b>ruido</b>',
                '50 Hz e 120 Hz… e un po’ di <b>rumore</b>',
                '50 Hz 和 120 Hz……再加一些<b>噪声</b>',
            ));
            await d.slide(noise, Number(noise.max) * 0.25, { ms: 1400 });
            await d.until(previewed, 5000);
            await d.wait(900);
            // The time axis is what the spectrum's axis is made of: how fast
            // it is sampled is how far the frequencies go, how long it lasts
            // is how finely they are told apart.
            const sampling = d.$('.create-data-axis .create-data-control[data-param="sampling"]');
            await d.reveal(sampling);
            // 1024 Hz for 2 s is 2048 samples, a power of two: the FFT then
            // takes the record as it is, its lines are 0.5 Hz apart, and 50 Hz
            // and 120 Hz each fall on one — the peaks read 1 and 0.5, the
            // amplitudes that were put in. (At 1000 Hz the record is padded to
            // 1024 or 2048, and a tone between two lines reads lower.)
            d.say(say(
                'The time axis: a sampling <b>frequency</b>, 1.024 kHz…',
                'L’axe du temps : une <b>fréquence</b> d’échantillonnage, 1,024 kHz…',
                'El eje de tiempo: una <b>frecuencia</b> de muestreo, 1,024 kHz…',
                'L’asse del tempo: una <b>frequenza</b> di campionamento, 1,024 kHz…',
                '时间轴：采样<b>频率</b> 1.024 kHz……',
            ));
            await d.tap(sampling.querySelector('.create-data-pair-modes [data-mode="frequency"]'));
            await d.type(sampling.querySelector('.create-data-number'), '1.024', { speed: 110 });
            await d.until(previewed, 5000);
            await d.wait(700);
            d.say(say(
                '…for <b>2 s</b>: 2,048 points, a spectrum up to 512 Hz every 0.5 Hz',
                '…pendant <b>2 s</b> : 2 048 points, un spectre jusqu’à 512 Hz tous les 0,5 Hz',
                '…durante <b>2 s</b>: 2048 puntos, un espectro hasta 512 Hz cada 0,5 Hz',
                '…per <b>2 s</b>: 2048 punti, uno spettro fino a 512 Hz ogni 0,5 Hz',
                '……持续 <b>2 s</b>：2048 个点，频谱到 512 Hz，每 0.5 Hz 一条谱线',
            ));
            await d.type(d.$('.create-data-axis-duration .create-data-number'), '2', { speed: 160 });
            await d.until(previewed, 5000);
            await d.wait(1400);
            d.say(say(
                'The controls write the formula. <b>Create</b>',
                'Les commandes écrivent la formule. <b>Créer</b>',
                'Los controles escriben la fórmula. <b>Crear</b>',
                'I controlli scrivono la formula. <b>Crea</b>',
                '控件会写出公式。<b>创建</b>',
            ));
            await d.reveal(d.$('.create-data-formula'));
            await d.wait(1000);
            await d.tap('.create-data-create');
            await d.until(() => !page() && d.$('.layout-panel .js-plotly-plot'), 8000);
            d.say(say(
                'It opens like a file. What is in it?',
                'Il s’ouvre comme un fichier. Que contient-il ?',
                'Se abre como un archivo. ¿Qué contiene?',
                'Si apre come un file. Cosa contiene?',
                '它像文件一样打开。里面有什么？',
            ));
            await d.wait(1200);
            await d.analysis('fft');
            if (!await d.until(() => d.$('.fft-spectrum-pane .js-plotly-plot')?._fullLayout && /ready/.test(d.$('.fft-status')?.className || ''), 8000)) {
                throw new Error('the spectrum of the created signal was not drawn');
            }
            const spectrum = d.$('.fft-spectrum-pane .js-plotly-plot');
            await d.cam(spectrum, 1.2, 800);
            // The legend sits on the tip of the first line: folded away, so
            // the pointer can go to the tip and the label read the line itself.
            const legendToggle = spectrum.querySelector('.legend-toggle-btn') || spectrum.parentElement?.querySelector('.legend-toggle-btn');
            if (legendToggle) await d.tap(legendToggle, { after: 300 });
            d.say(say(
                'The FFT finds the two tones: <b>50 Hz</b>…',
                'La FFT retrouve les deux tons : <b>50 Hz</b>…',
                'La FFT encuentra los dos tonos: <b>50 Hz</b>…',
                'La FFT ritrova i due toni: <b>50 Hz</b>…',
                'FFT 找出了两个频率：<b>50 Hz</b>……',
            ));
            await d.move(plotPoint(spectrum, 50, 0.95));
            await d.wait(1700);
            d.say(say(
                '…and <b>120 Hz</b>, half as high: as they were put in',
                '…et <b>120 Hz</b>, moitié moins haut : comme on les a mis',
                '…y <b>120 Hz</b>, la mitad de alto: como se pusieron',
                '…e <b>120 Hz</b>, alto la metà: come sono stati inseriti',
                '……和 <b>120 Hz</b>，幅值一半：与设定一致',
            ));
            await d.move(plotPoint(spectrum, 120, 0.48));
            await d.wait(2000);
            await d.cam(null, null, 800);
            await d.park(600);
            await d.wait(1200);
        },
    },

    {
        id: 'create-data-heatmap', g: 'signals', icon: '▦', est: 40000,
        t: say('Create data: a city’s year, on a calendar', 'Créer des données : l’année d’une ville, en calendrier', 'Crear datos: el año de una ciudad, en calendario', 'Crea dati: l’anno di una città, in calendario', '创建数据：一座城市的一年，按日历查看'),
        d: say(
            'The <b>Energy</b> cards of <b>Create data</b> give whole scenarios on a calendar axis: a solar site, a home, a city, a wind site. Here the electricity demand of a city over one year, every ten minutes. The <b>Calendar heatmap</b> then lays it out week by week: working days against weekends, winter against summer — and the air temperature under it, which explains the seasons. Synthetic data, for learning the analyses.',
            'Les cartes <b>Énergie</b> de <b>Créer des données</b> donnent des scénarios entiers sur un axe calendaire : site solaire, logement, ville, site éolien. Ici la demande d’électricité d’une ville sur un an, toutes les dix minutes. La <b>Heatmap calendrier</b> la range ensuite semaine par semaine : jours ouvrés contre week-ends, hiver contre été — et la température de l’air en dessous, qui explique les saisons. Des données synthétiques, pour apprendre les analyses.',
            'Las tarjetas <b>Energía</b> de <b>Crear datos</b> dan escenarios completos sobre un eje de calendario: sitio solar, vivienda, ciudad, sitio eólico. Aquí la demanda eléctrica de una ciudad durante un año, cada diez minutos. El <b>Heatmap calendario</b> la ordena luego semana a semana: días laborables frente a fines de semana, invierno frente a verano — y debajo la temperatura del aire, que explica las estaciones. Datos sintéticos, para aprender los análisis.',
            'Le schede <b>Energia</b> di <b>Crea dati</b> danno scenari completi su un asse di calendario: sito solare, abitazione, città, sito eolico. Qui la domanda elettrica di una città in un anno, ogni dieci minuti. La <b>Heatmap calendario</b> la dispone poi settimana per settimana: giorni feriali contro fine settimana, inverno contro estate — e sotto la temperatura dell’aria, che spiega le stagioni. Dati sintetici, per imparare le analisi.',
            '<b>创建数据</b>的<b>能源</b>卡片给出日历时间轴上的完整场景：光伏站点、住宅、城市、风电站点。这里是一座城市一年的用电需求，每十分钟一个点。<b>日历热力图</b>随后按周排列：工作日对比周末，冬季对比夏季——下方的气温则解释了季节变化。这些是用于学习分析方法的合成数据。',
        ),
        async run(d) {
            const page = () => d.$('.create-data-page');
            const previewed = () => { const state = d.app._createData; return !!state && !state.pending && !!state.results; };
            d.say(say(
                '<b>Create data</b> also makes whole scenarios',
                '<b>Créer des données</b> fabrique aussi des scénarios entiers',
                '<b>Crear datos</b> también genera escenarios completos',
                '<b>Crea dati</b> genera anche scenari completi',
                '<b>创建数据</b>还能生成完整的场景',
            ));
            await d.wait(900);
            await d.tap('#welcome-create-btn');
            await d.until(() => page(), 5000);
            await d.wait(600);
            const city = d.$('.create-data-card[data-scenario="city"]');
            await d.reveal(city);
            d.say(say(
                'An <b>Energy</b> card: the electricity demand of a <b>city</b>',
                'Une carte <b>Énergie</b> : la demande d’électricité d’une <b>ville</b>',
                'Una tarjeta de <b>Energía</b>: la demanda eléctrica de una <b>ciudad</b>',
                'Una scheda <b>Energia</b>: la domanda elettrica di una <b>città</b>',
                '一张<b>能源</b>卡片：一座<b>城市</b>的用电需求',
            ));
            await d.wait(500);
            await d.tap(city);
            // The same weather and the same demand at every run of the demo.
            d.app._createDataSetSeed(7);
            await d.until(previewed, 8000);
            await d.wait(1100);
            d.say(say(
                '<b>One year</b>, a value every 10 minutes',
                '<b>Un an</b>, une valeur toutes les 10 minutes',
                '<b>Un año</b>, un valor cada 10 minutos',
                '<b>Un anno</b>, un valore ogni 10 minuti',
                '<b>一年</b>，每 10 分钟一个值',
            ));
            const year = d.$('.create-data-chip[data-preset="createDataAxisYear10Min"]');
            await d.reveal(year);
            await d.tap(year);
            await d.until(previewed, 15000);
            await d.wait(1500);
            await d.tap('.create-data-create');
            if (!await d.until(() => !page() && d.app.files.size === 1
                && d.$$('.layout-panel .js-plotly-plot').some(gd => (gd.data || []).some(trace => /demand/.test(trace.name || ''))), 20000)) {
                throw new Error('the year of the city was not created');
            }
            d.say(say(
                'The plot opens on the first week. And the whole <b>year</b>?',
                'Le tracé s’ouvre sur la première semaine. Et l’<b>année</b> entière ?',
                'El gráfico se abre en la primera semana. ¿Y el <b>año</b> entero?',
                'Il grafico si apre sulla prima settimana. E l’<b>anno</b> intero?',
                '图表先显示第一周。那<b>整年</b>呢？',
            ));
            await d.wait(1700);
            await d.analysis('heatmap');
            const heatmap = () => d.app.plotManager.plots.get(d.panel(0).dataset.id)?.heatmapDiv;
            if (!await d.until(() => heatmap()?._fullLayout?.yaxis?._length > 0 && (heatmap().data || []).length >= 2
                && !/loading|muted/.test(d.$('.heatmap-status')?.className || ''), 20000)) {
                throw new Error('the calendar heatmap of the created year was not drawn');
            }
            await d.wait(600);
            d.say(say(
                'The <b>Calendar heatmap</b>: a column a week, a row a weekday',
                'La <b>Heatmap calendrier</b> : une colonne par semaine, une ligne par jour',
                'El <b>Heatmap calendario</b>: una columna por semana, una fila por día',
                'La <b>Heatmap calendario</b>: una colonna per settimana, una riga per giorno',
                '<b>日历热力图</b>：每周一列，每个星期几一行',
            ));
            const gd = heatmap();
            await d.cam(gd, 1.15, 800);
            await d.wait(1400);
            // The pointer goes beside the cells, not over them: over a cell
            // the heatmap shows its label, a box as large as what is pointed
            // at. The first subplot's rows are Monday (0) to Sunday (6).
            const beside = (row) => {
                const r = gd.getBoundingClientRect();
                const xa = gd._fullLayout.xaxis;
                const ya = gd._fullLayout.yaxis;
                return [r.left + xa._offset - 26, r.top + ya._offset + ya._length * (row + 0.5) / 7];
            };
            const above = (fx, axis = gd._fullLayout.yaxis) => {
                const r = gd.getBoundingClientRect();
                const xa = gd._fullLayout.xaxis;
                return [r.left + xa._offset + xa._length * fx, r.top + axis._offset - 7];
            };
            d.say(say(
                '<b>Saturday</b> and <b>Sunday</b> are darker all year: less demand',
                '<b>Samedi</b> et <b>dimanche</b> sont plus sombres toute l’année : moins de demande',
                '<b>Sábado</b> y <b>domingo</b> son más oscuros todo el año: menos demanda',
                '<b>Sabato</b> e <b>domenica</b> sono più scuri tutto l’anno: meno domanda',
                '<b>周六</b>和<b>周日</b>全年都更暗：需求更低',
            ));
            await d.move(beside(5), 900);
            await d.wait(1000);
            await d.move(beside(6), 700);
            await d.wait(1500);
            d.say(say(
                'Winter is bright, summer dark: the <b>seasons</b>',
                'L’hiver est clair, l’été sombre : les <b>saisons</b>',
                'El invierno es claro, el verano oscuro: las <b>estaciones</b>',
                'L’inverno è chiaro, l’estate scura: le <b>stagioni</b>',
                '冬季亮、夏季暗：这是<b>季节</b>',
            ));
            await d.move(above(0.04), 900);
            await d.wait(700);
            await d.move(above(0.55), 1700);
            await d.wait(700);
            await d.move(above(0.97), 1300);
            await d.wait(700);
            d.say(say(
                'Under it, the <b>air temperature</b>: cold weeks, high demand',
                'En dessous, la <b>température de l’air</b> : semaines froides, forte demande',
                'Debajo, la <b>temperatura del aire</b>: semanas frías, demanda alta',
                'Sotto, la <b>temperatura dell’aria</b>: settimane fredde, domanda alta',
                '下方是<b>气温</b>：寒冷的几周，需求更高',
            ));
            const second = gd._fullLayout.yaxis2;
            if (second?._length) await d.move(above(0.04, second), 1200);
            await d.wait(2200);
            await d.cam(null, null, 800);
            await d.park(600);
            await d.wait(1200);
        },
    },

    {
        id: 'fft', g: 'analysis', icon: '∿', est: 34000,
        t: say('Frequency spectrum (FFT)', 'Spectre de fréquence (FFT)', 'Espectro de frecuencia (FFT)', 'Spettro di frequenza (FFT)', '频谱 (FFT)'),
        d: say(
            'Any time-series panel can show the spectrum of its signals: <b>Analysis ▾ → Fourier (FFT)</b>. Choose a window, analyse only a part of the record, limit the frequency axis, and read the peaks with the pointer.',
            'Tout panneau de séries temporelles peut montrer le spectre de ses signaux : <b>Analyse ▾ → Fourier (FFT)</b>. Choisissez une fenêtre, n’analysez qu’une partie de l’enregistrement, limitez l’axe des fréquences et lisez les pics avec le pointeur.',
            'Cualquier panel de series temporales puede mostrar el espectro de sus señales: <b>Análisis ▾ → Fourier (FFT)</b>. Elija una ventana, analice solo una parte del registro, limite el eje de frecuencia y lea los picos con el puntero.',
            'Ogni pannello di serie temporali può mostrare lo spettro dei suoi segnali: <b>Analisi ▾ → Fourier (FFT)</b>. Scegli una finestra, analizza solo una parte della registrazione, limita l’asse delle frequenze e leggi i picchi con il puntatore.',
            '任何时间序列面板都能显示信号的频谱：<b>分析 ▾ → Fourier (FFT)</b>。可选择窗函数、只分析记录的一部分、限制频率轴，并用指针读取峰值。',
        ),
        async setup(d) {
            await d.loadText('motor_vibration.csv', motorCsv());
        },
        async run(d) {
            d.say(say(
                'Drag a signal onto a panel',
                'Glissez un signal sur un panneau',
                'Arrastre una señal a un panel',
                'Trascina un segnale su un pannello',
                '把信号拖到面板上',
            ));
            await d.plot('vibration');
            await d.until(() => d.$('.layout-panel .js-plotly-plot'), 5000);
            d.say(say(
                'Noise… what is in it?',
                'Du bruit… que contient-il ?',
                'Ruido… ¿qué hay dentro?',
                'Rumore… cosa c’è dentro?',
                '一片噪声……里面有什么？',
            ));
            await d.wait(1800);
            const toolbar = d.panel(0).querySelector('.layout-panel-toolbar');
            await d.cam({ el: toolbar, ax: 0.62 }, 1.5, 700);
            d.say(say(
                '<b>Analysis ▾</b> → Fourier (FFT)',
                '<b>Analyse ▾</b> → Fourier (FFT)',
                '<b>Análisis ▾</b> → Fourier (FFT)',
                '<b>Analisi ▾</b> → Fourier (FFT)',
                '<b>分析 ▾</b> → Fourier (FFT)',
            ));
            await d.analysis('fft');
            await d.until(() => d.$('.fft-spectrum-pane .js-plotly-plot')?._fullLayout && /ready/.test(d.$('.fft-status')?.className || ''), 8000);
            await d.cam(null, null, 900);
            const spectrum = d.$('.fft-spectrum-pane .js-plotly-plot');
            d.say(say(
                'The signal above, its spectrum below',
                'Le signal en haut, son spectre en bas',
                'Arriba la señal, abajo su espectro',
                'Sopra il segnale, sotto il suo spettro',
                '上方是信号，下方是它的频谱',
            ));
            await d.wait(2000);

            // Read the two peaks with the pointer.
            await d.cam(spectrum, 1.25, 800);
            d.say(say(
                'Two tones: <b>50 Hz</b> and <b>120 Hz</b>',
                'Deux tons : <b>50 Hz</b> et <b>120 Hz</b>',
                'Dos tonos: <b>50 Hz</b> y <b>120 Hz</b>',
                'Due toni: <b>50 Hz</b> e <b>120 Hz</b>',
                '两个频率成分：<b>50 Hz</b> 和 <b>120 Hz</b>',
            ));
            await d.move(plotPoint(spectrum, 50, 0.5));
            await d.wait(1300);
            await d.move(plotPoint(spectrum, 120, 0.3));
            await d.wait(1300);

            // Options: a window, then the frequency axis.
            const options = d.$('.fft-options');
            await d.cam([spectrum, options], 1.1, 800);
            const windowList = listWith(options, 'hann');
            await d.reveal(windowList);
            d.say(say(
                'A <b>window</b> narrows the foot of the peaks',
                'Une <b>fenêtre</b> affine le pied des pics',
                'Una <b>ventana</b> afina la base de los picos',
                'Una <b>finestra</b> restringe la base dei picchi',
                '<b>窗函数</b>让峰的底部更窄',
            ));
            await d.choose(windowList, 'hann');
            await d.wait(1200);
            const fmax = d.$$('.fft-axis-limit-slider')[1];
            await d.reveal(fmax);
            d.say(say(
                'Limit the frequency axis to look closer',
                'Limitez l’axe des fréquences pour voir de plus près',
                'Limite el eje de frecuencia para ver más de cerca',
                'Limita l’asse delle frequenze per guardare più da vicino',
                '限制频率轴，看得更仔细',
            ));
            const lo = Number(fmax.min || 0);
            const hi = Number(fmax.max || 100);
            await d.slide(fmax, lo + (hi - lo) * 0.4, { ms: 1300 });
            await d.wait(1200);

            // Only a part of the record.
            const segmented = options.querySelector('.fft-segmented');
            await d.reveal(segmented);
            await d.cam(null, null, 800);
            d.say(say(
                '<b>Selection</b>: the spectrum of a part of the record',
                '<b>Sélection</b> : le spectre d’une partie de l’enregistrement',
                '<b>Selección</b>: el espectro de una parte del registro',
                '<b>Selezione</b>: lo spettro di una parte della registrazione',
                '<b>选区</b>：只看记录中一段的频谱',
            ));
            await d.tap(segmented.querySelectorAll('button')[1]);
            await d.wait(500);
            const end = d.$$('.fft-range-bound .fft-range-input')[1];
            const e0 = Number(end.min || 0);
            const e1 = Number(end.max || 100);
            await d.slide(end, e0 + (e1 - e0) * 0.3, { ms: 1400 });
            await d.park(600);
            await d.wait(1000);
        },
    },

    {
        id: 'temporal-profile', g: 'analysis', icon: '◔', est: 30000,
        t: say('Temporal profile', 'Profil temporel', 'Perfil temporal', 'Profilo temporale', '时间剖面'),
        d: say(
            'What does a typical day look like? <b>Analysis ▾ → Temporal profile</b> folds a long record onto one day, week, month or year and draws the mean with its spread — all days together, or working days and weekends apart.',
            'À quoi ressemble une journée type ? <b>Analyse ▾ → Profil temporel</b> replie un long enregistrement sur un jour, une semaine, un mois ou une année et trace la moyenne avec sa dispersion — tous les jours ensemble, ou jours ouvrés et week-ends séparés.',
            '¿Cómo es un día típico? <b>Análisis ▾ → Perfil temporal</b> pliega un registro largo sobre un día, una semana, un mes o un año y dibuja la media con su dispersión — todos los días juntos, o laborables y fines de semana por separado.',
            'Com’è una giornata tipo? <b>Analisi ▾ → Profilo temporale</b> ripiega una lunga registrazione su un giorno, una settimana, un mese o un anno e disegna la media con la sua dispersione — tutti i giorni insieme, o feriali e fine settimana separati.',
            '典型的一天是什么样？<b>分析 ▾ → 时间剖面</b>把一段长记录折叠到一天、一周、一月或一年上，画出均值及其离散程度——所有日子合在一起，或工作日与周末分开。',
        ),
        async setup(d) {
            await d.loadText('building_load.csv', buildingCsv());
        },
        async run(d) {
            d.say(say(
                'Eight weeks of hourly consumption',
                'Huit semaines de consommation horaire',
                'Ocho semanas de consumo horario',
                'Otto settimane di consumi orari',
                '八周的逐小时用电量',
            ));
            await d.plot('load_kW');
            await d.until(() => d.$('.layout-panel .js-plotly-plot'), 5000);
            await d.wait(1500);
            const toolbar = d.panel(0).querySelector('.layout-panel-toolbar');
            await d.cam({ el: toolbar, ax: 0.62 }, 1.5, 700);
            d.say(say(
                '<b>Analysis ▾</b> → Temporal profile',
                '<b>Analyse ▾</b> → Profil temporel',
                '<b>Análisis ▾</b> → Perfil temporal',
                '<b>Analisi ▾</b> → Profilo temporale',
                '<b>分析 ▾</b> → 时间剖面',
            ));
            await d.analysis('temporal-profile');
            const segs = () => d.$$('.layout-panel .hist-seg-btn');
            await d.until(() => segs().length >= 7 && d.$$('.layout-panel .js-plotly-plot').length >= 2, 8000);
            await d.cam(null, null, 900);
            d.say(say(
                'The average day: mean and <b>±1σ</b> band, hour by hour',
                'La journée moyenne : moyenne et bande <b>±1σ</b>, heure par heure',
                'El día promedio: media y banda <b>±1σ</b>, hora por hora',
                'La giornata media: media e banda <b>±1σ</b>, ora per ora',
                '平均的一天：逐小时的均值与 <b>±1σ</b> 区间',
            ));
            await d.wait(2600);

            // segs(): [Day, Week, Month, Year, Multi-year, All days, By day type, Columns, Mean line, ±1σ]
            d.say(say(
                '<b>By day type</b>: working days and weekends apart',
                '<b>Par type de jour</b> : jours ouvrés et week-ends séparés',
                '<b>Por tipo de día</b>: laborables y fines de semana por separado',
                '<b>Per tipo di giorno</b>: feriali e fine settimana separati',
                '<b>按日类型</b>：工作日与周末分开',
            ));
            await d.reveal(segs()[6]);
            await d.tap(segs()[6]);
            await d.wait(2600);

            d.say(say(
                'Period <b>Week</b>: the average week',
                'Période <b>Semaine</b> : la semaine moyenne',
                'Período <b>Semana</b>: la semana promedio',
                'Periodo <b>Settimana</b>: la settimana media',
                '周期选<b>周</b>：平均的一周',
            ));
            await d.reveal(segs()[1]);
            await d.tap(segs()[1]);
            await d.wait(2600);

            const profile = d.$$('.layout-panel .js-plotly-plot')[1];
            d.say(say(
                'Point at the curve to read a value',
                'Pointez la courbe pour lire une valeur',
                'Apunte a la curva para leer un valor',
                'Punta la curva per leggere un valore',
                '指向曲线即可读数',
            ));
            await d.move(plotArea(profile, 0.12, 0.45));
            await d.move(plotArea(profile, 0.62, 0.4), 1600);
            await d.wait(1200);
        },
    },

    {
        id: 'curve-fit', g: 'analysis', icon: '⌒', est: 28000,
        t: say('Curve fit: a time constant', 'Ajustement de courbes : une constante de temps', 'Ajuste de curvas: una constante de tiempo', 'Adattamento curve: una costante di tempo', '曲线拟合：求时间常数'),
        d: say(
            '<b>Analysis ▾ → Curve fit</b> fits a line, a parabola, a power law, an exponential or a <b>first-order response</b> to a stretch of a signal. Place the green stretch on the plot, choose the model, and read the parameters — here the time constant <b>τ</b> of a temperature settling after a step — with the residuals in the pane below.',
            '<b>Analyse ▾ → Ajustement de courbes</b> ajuste une droite, une parabole, une loi de puissance, une exponentielle ou une <b>réponse du premier ordre</b> sur un tronçon d’un signal. Placez le tronçon vert sur le graphique, choisissez le modèle et lisez les paramètres — ici la constante de temps <b>τ</b> d’une température qui se stabilise après un échelon — avec les résidus dans le volet du bas.',
            '<b>Análisis ▾ → Ajuste de curvas</b> ajusta una recta, una parábola, una ley de potencia, una exponencial o una <b>respuesta de primer orden</b> a un tramo de una señal. Coloque el tramo verde en el gráfico, elija el modelo y lea los parámetros — aquí la constante de tiempo <b>τ</b> de una temperatura que se estabiliza tras un escalón — con los residuos en el panel de abajo.',
            '<b>Analisi ▾ → Adattamento curve</b> adatta una retta, una parabola, una legge di potenza, un’esponenziale o una <b>risposta del primo ordine</b> a un tratto di un segnale. Posiziona il tratto verde sul grafico, scegli il modello e leggi i parametri — qui la costante di tempo <b>τ</b> di una temperatura che si assesta dopo un gradino — con i residui nel riquadro in basso.',
            '<b>分析 ▾ → 曲线拟合</b>可对信号的一段拟合直线、抛物线、幂函数、指数或<b>一阶响应</b>。在图上放好绿色区段，选择模型，然后读取参数——这里是温度在阶跃后趋于稳定的时间常数 <b>τ</b>——下方窗格显示残差。',
        ),
        async setup(d) {
            await d.loadText('oven_step.csv', ovenStepCsv());
        },
        async run(d) {
            const panel = d.panel(0);
            const fitted = () => {
                const result = d.app.plotManager.plots.get(panel.dataset.id)?._curveFitResults?.[0]?.result;
                return !computing(d) && result?.fit?.status === 'ok' ? result.fit : null;
            };
            d.say(say(
                'An oven after a step of its set point',
                'Un four après un échelon de sa consigne',
                'Un horno tras un escalón de su consigna',
                'Un forno dopo un gradino del setpoint',
                '设定值阶跃之后的炉温',
            ));
            await d.plot('temperature');
            await d.until(() => panel.querySelector('.js-plotly-plot')?._fullLayout, 5000);
            await d.wait(1400);
            await d.cam({ el: panel.querySelector('.layout-panel-toolbar'), ax: 0.62 }, 1.5, 700);
            d.say(say(
                '<b>Analysis ▾</b> → Curve fit',
                '<b>Analyse ▾</b> → Ajustement de courbes',
                '<b>Análisis ▾</b> → Ajuste de curvas',
                '<b>Analisi ▾</b> → Adattamento curve',
                '<b>分析 ▾</b> → 曲线拟合',
            ));
            await d.analysis('curve-fit');
            if (!await d.until(() => panel.querySelector('.curve-fit-options .phase2d-fit-type-select') && timePlot(d)?._fullLayout, 8000)) {
                throw new Error('guide: the curve fit did not open');
            }
            await d.cam(null, null, 800);

            const type = panel.querySelector('.curve-fit-options .phase2d-fit-type-select');
            d.say(say(
                'Fit type: <b>First-order response + offset</b>',
                'Type d’ajustement : <b>Réponse du premier ordre + décalage</b>',
                'Tipo de ajuste: <b>Respuesta de primer orden + offset</b>',
                'Tipo di adattamento: <b>Risposta del primo ordine + offset</b>',
                '拟合类型：<b>一阶响应 + 偏移</b>',
            ));
            await d.choose(type, 'first-order-offset');
            if (!await d.until(fitted, 15000)) throw new Error('guide: no first-order fit');
            await d.wait(700);

            d.say(say(
                'Drag the edges of the green stretch: from the step to the plateau',
                'Glissez les bords du tronçon vert : de l’échelon au palier',
                'Arrastre los bordes del tramo verde: del escalón a la meseta',
                'Trascina i bordi del tratto verde: dal gradino al plateau',
                '拖动绿色区段的两条边：从阶跃处到平台',
            ));
            await dragRangeEdge(d, 'x1', 63, { fy: 0.6 });
            await dragRangeEdge(d, 'x2', 540, { fy: 0.6 });
            // The fit follows the stretch: wait for the one of the new range.
            if (!await d.until(() => Math.abs((fitted()?.timeConstant || 0) - 90) < 15, 15000)) throw new Error('guide: the fit did not follow the stretch');
            d.say(say(
                'The dashed curve is the fit; its residuals are below',
                'La courbe en tirets est l’ajustement ; ses résidus sont en dessous',
                'La curva de trazos es el ajuste; sus residuos están debajo',
                'La curva tratteggiata è l’adattamento; i residui sono sotto',
                '虚线是拟合曲线；下方是它的残差',
            ));
            await d.wait(2200);

            const result = panel.querySelector('.curve-fit-options .phase2d-fit-result');
            await d.reveal(panel.querySelector('.curve-fit-options .phase2d-fit-stats') || result);
            await d.cam(result, 1.7, 800);
            d.say(say(
                'The time constant: <b>τ ≈ 90 s</b> — with the gain K and R²',
                'La constante de temps : <b>τ ≈ 90 s</b> — avec le gain K et R²',
                'La constante de tiempo: <b>τ ≈ 90 s</b> — con la ganancia K y R²',
                'La costante di tempo: <b>τ ≈ 90 s</b> — con il guadagno K e R²',
                '时间常数：<b>τ ≈ 90 s</b>——还有增益 K 和 R²',
            ));
            // (the results are written again whenever the fit is: the row as it is now)
            const tau = Array.from(panel.querySelectorAll('.curve-fit-options .phase2d-fit-coeff'))
                .find((e) => e.querySelector('.phase2d-fit-coeff-k')?.textContent.trim() === 'τ')
                ?.querySelector('.phase2d-fit-coeff-v');
            if (!tau?.getClientRects().length) throw new Error('guide: the fit shows no time constant');
            await d.move({ el: tau, ax: 0.9, dx: 14 });
            await d.wait(3000);
            await d.cam(null, null, 800);
            await d.park(500);
            await d.wait(600);
        },
    },

    {
        id: 'trend', g: 'analysis', icon: '⟋', est: 36000,
        t: say('Trend: mean and slope of a stretch', 'Tendance : moyenne et pente d’un tronçon', 'Tendencia: media y pendiente de un tramo', 'Tendenza: media e pendenza di un tratto', '趋势：一段的均值与斜率'),
        d: say(
            'Is a signal drifting, and how fast? <b>Analysis ▾ → Trend analysis</b> takes stretches of a signal and gives the mean, the spread and the slope of each — with a line, a parabola or an exponential drawn over it — in a table that compares the stretches.',
            'Un signal dérive-t-il, et à quelle vitesse ? <b>Analyse ▾ → Analyse de tendance</b> prend des tronçons d’un signal et donne la moyenne, la dispersion et la pente de chacun — avec une droite, une parabole ou une exponentielle tracée par-dessus — dans un tableau qui compare les tronçons.',
            '¿Una señal deriva, y a qué ritmo? <b>Análisis ▾ → Análisis de tendencia</b> toma tramos de una señal y da la media, la dispersión y la pendiente de cada uno — con una recta, una parábola o una exponencial dibujada encima — en una tabla que compara los tramos.',
            'Un segnale sta derivando, e a che velocità? <b>Analisi ▾ → Analisi di tendenza</b> prende tratti di un segnale e dà la media, la dispersione e la pendenza di ciascuno — con una retta, una parabola o un’esponenziale disegnata sopra — in una tabella che confronta i tratti.',
            '信号在漂移吗？漂得多快？<b>分析 ▾ → 趋势分析</b>选取信号的若干区段，给出每段的均值、离散程度和斜率——并可叠加直线、抛物线或指数曲线——再用一张表比较各段。',
        ),
        async setup(d) {
            await d.loadText('leak_test.csv', leakTestCsv());
        },
        async run(d) {
            const panel = d.panel(0);
            const options = () => panel.querySelector('.trend-options');
            d.say(say(
                'A leak test: is the pressure falling, and how fast?',
                'Un essai d’étanchéité : la pression baisse-t-elle, et à quelle vitesse ?',
                'Una prueba de fugas: ¿baja la presión, y a qué ritmo?',
                'Una prova di tenuta: la pressione scende, e a che velocità?',
                '一次泄漏测试：压力在下降吗？降得多快？',
            ));
            await d.plot('pressure');
            await d.until(() => panel.querySelector('.js-plotly-plot')?._fullLayout, 5000);
            await d.wait(1500);
            await d.cam({ el: panel.querySelector('.layout-panel-toolbar'), ax: 0.62 }, 1.5, 700);
            d.say(say(
                '<b>Analysis ▾</b> → Trend analysis',
                '<b>Analyse ▾</b> → Analyse de tendance',
                '<b>Análisis ▾</b> → Análisis de tendencia',
                '<b>Analisi ▾</b> → Analisi di tendenza',
                '<b>分析 ▾</b> → 趋势分析',
            ));
            await d.analysis('trend');
            if (!await d.until(() => options()?.querySelector('.trend-stats') && timePlot(d)?._fullLayout && !computing(d), 10000)) {
                throw new Error('guide: the trend analysis did not open');
            }
            await d.cam(null, null, 800);

            d.say(say(
                'Drag the green stretch past the settling of the first minutes',
                'Glissez le tronçon vert après la stabilisation des premières minutes',
                'Arrastre el tramo verde más allá del asentamiento de los primeros minutos',
                'Trascina il tratto verde oltre l’assestamento dei primi minuti',
                '把绿色区段拖到最初几分钟的稳定过程之后',
            ));
            await dragRangeEdge(d, 'x2', 56, { fy: 0.75 });
            await dragRangeEdge(d, 'x1', 15, { fy: 0.75 });
            await d.until(() => !computing(d), 8000);
            d.say(say(
                'The dotted line is its <b>mean</b>',
                'La ligne pointillée est sa <b>moyenne</b>',
                'La línea punteada es su <b>valor medio</b>',
                'La linea punteggiata è la sua <b>media</b>',
                '点线是它的<b>均值</b>',
            ));
            await d.wait(1800);

            const linear = options().querySelector('input[data-trend-curve="linear"]');
            await d.reveal(linear);
            d.say(say(
                '<b>Linear</b>: a line through the stretch',
                '<b>Linéaire</b> : une droite à travers le tronçon',
                '<b>Lineal</b>: una recta a través del tramo',
                '<b>Lineare</b>: una retta attraverso il tratto',
                '<b>线性</b>：过这一段的一条直线',
            ));
            await d.tap(linear, { after: 300 });
            // (the value of the first coefficient named a: the line's, since
            // the rows of a result take no room of their own, only their cells do)
            const slope = () => Array.from(options().querySelectorAll('.trend-fit-block .phase2d-fit-coeff'))
                .find((e) => e.querySelector('.phase2d-fit-coeff-k')?.textContent.trim() === 'a')
                ?.querySelector('.phase2d-fit-coeff-v');
            if (!await d.until(() => !computing(d) && slope() && timePlot(d).data.length >= 3, 10000)) throw new Error('guide: no linear trend');
            await d.wait(1400);
            const mean = options().querySelector('input[data-trend-curve="mean"]');
            const curves = timePlot(d).data.length;
            d.say(say(
                'Untick <b>Mean</b>: each curve is drawn on its own — the line stays',
                'Décochez <b>Moyenne</b> : chaque courbe se trace séparément — la droite reste',
                'Desmarque <b>Valor medio</b>: cada curva se dibuja por separado — la recta queda',
                'Togli la spunta a <b>Media</b>: ogni curva si disegna da sola — la retta resta',
                '取消勾选<b>均值</b>：每条曲线各自独立——直线保留',
            ));
            await d.tap(options().querySelector('input[data-trend-curve="mean"]') || mean, { after: 300 });
            if (!await d.until(() => !computing(d) && timePlot(d).data.length < curves && slope(), 10000)) throw new Error('guide: the mean was not taken off');
            await d.move(plotArea(timePlot(d), 0.5, 0.2), 600);
            await d.wait(1600);

            await d.reveal(options().querySelector('.trend-fit-block'));
            await d.cam([options().querySelector('.trend-stats'), options().querySelector('.trend-fit-block')], 1.7, 800);
            d.say(say(
                'Mean, σ — and the slope <b>a ≈ −0.012 bar/min</b>: the leak rate',
                'Moyenne, σ — et la pente <b>a ≈ −0,012 bar/min</b> : le débit de fuite',
                'Media, σ — y la pendiente <b>a ≈ −0,012 bar/min</b>: la tasa de fuga',
                'Media, σ — e la pendenza <b>a ≈ −0,012 bar/min</b>: il tasso di perdita',
                '均值、σ——以及斜率 <b>a ≈ −0.012 bar/min</b>：即泄漏速率',
            ));
            await d.move({ el: slope(), ax: 0.9, dx: 14 });
            await d.wait(3200);
            await d.cam(null, null, 800);
            await d.park(500);
            await d.wait(600);
        },
    },

    {
        id: 'measure', g: 'analysis', icon: '⇔', est: 53000,
        t: say('Measure: cursors, statistics, integral', 'Mesurer : curseurs, statistiques, intégrale', 'Medir: cursores, estadísticas, integral', 'Misurare: cursori, statistiche, integrale', '测量：光标、统计与积分'),
        d: say(
            'Three ways to put a number on a curve. <b>A|B</b>, the measurement cursors: two lines to drag, with the time and the value between them — hold Ctrl to drag both at once. <b>Σ</b>: minimum, maximum, mean and RMS of every signal of the panel. And <b>Analysis ▾ → Integral</b>: the area under a signal over a stretch — the energy, when the signal is a power.',
            'Trois façons de mettre un chiffre sur une courbe. <b>A|B</b>, les curseurs de mesure : deux lignes à glisser, avec le temps et la valeur entre elles — avec Ctrl, les deux à la fois. <b>Σ</b> : minimum, maximum, moyenne et RMS de chaque signal du panneau. Et <b>Analyse ▾ → Intégrale</b> : l’aire sous un signal sur un tronçon — l’énergie, quand le signal est une puissance.',
            'Tres maneras de ponerle un número a una curva. <b>A|B</b>, los cursores de medida: dos líneas para arrastrar, con el tiempo y el valor entre ellas — con Ctrl, las dos a la vez. <b>Σ</b>: mínimo, máximo, media y RMS de cada señal del panel. Y <b>Análisis ▾ → Integral</b>: el área bajo una señal en un tramo — la energía, cuando la señal es una potencia.',
            'Tre modi per dare un numero a una curva. <b>A|B</b>, i cursori di misura: due linee da trascinare, con il tempo e il valore tra di esse — con Ctrl, entrambe insieme. <b>Σ</b>: minimo, massimo, media e RMS di ogni segnale del pannello. E <b>Analisi ▾ → Integrale</b>: l’area sotto un segnale su un tratto — l’energia, quando il segnale è una potenza.',
            '给曲线读数的三种方式。<b>A|B</b> 测量光标：拖动两条线，读出它们之间的时间差和数值差——按住 Ctrl 可同时拖动两条。<b>Σ</b>：面板中每个信号的最小值、最大值、均值和 RMS。还有<b>分析 ▾ → 积分</b>：信号在一段上的面积——当信号是功率时，就是能量。',
        ),
        async setup(d) {
            await d.loadText('thermal_loop.csv', thermalLoopCsv({ heat: true }));
            // The heat flow is already on a panel, as after a first look.
            d.app.plotManager._handleVariableDrop(d.panel(0).dataset.id, ['heat'], d.panel(0), { axis: 'y' });
            await d.until(() => d.$('.layout-panel .js-plotly-plot')?._fullLayout, 6000);
        },
        async run(d) {
            const panel = d.panel(0);
            const plot = () => d.app.plotManager.plots.get(panel.dataset.id);
            // A time of the record, as its axis counts it: seconds.
            const minute = (m) => m * 60;
            const toolbar = panel.querySelector('.layout-panel-toolbar');
            // Where a cursor is, and where it is wanted, within a few seconds.
            const cursorAt = (which, m) => Math.abs(plot().cursors[which] - minute(m)) < 90;
            d.say(say(
                'The heat flow of a thermal loop, over two hours',
                'Le flux de chaleur d’une boucle thermique, sur deux heures',
                'El flujo de calor de un lazo térmico, durante dos horas',
                'Il flusso di calore di un circuito termico, in due ore',
                '一个热力回路两小时内的热流量',
            ));
            await d.wait(1500);

            // ── Cursors ──
            const cursorButton = panel.querySelector('.cursor-btn');
            await d.cam({ el: toolbar, ax: 0.95 }, 1.6, 700);
            d.say(say(
                '<b>A|B</b>: the measurement cursors',
                '<b>A|B</b> : les curseurs de mesure',
                '<b>A|B</b>: los cursores de medida',
                '<b>A|B</b>: i cursori di misura',
                '<b>A|B</b>：测量光标',
            ));
            await d.tap(cursorButton, { after: 300 });
            if (!await d.until(() => panel.querySelector('.cursor-overlay-line-a') && panel.querySelector('.cursor-info-values'), 4000)) {
                throw new Error('guide: the cursors did not open');
            }
            await d.cam(null, null, 800);
            const gd = timePlot(d);
            const line = (which) => panel.querySelector(`.cursor-overlay-line-${which}`);
            d.say(say(
                'Drag <b>A</b> to the start of a pump stage, <b>B</b> to its end',
                'Glissez <b>A</b> au début d’un palier de la pompe, <b>B</b> à sa fin',
                'Arrastre <b>A</b> al inicio de una etapa de la bomba, <b>B</b> a su final',
                'Trascina <b>A</b> all’inizio di uno stadio della pompa, <b>B</b> alla sua fine',
                '把 <b>A</b> 拖到水泵某一档的起点，<b>B</b> 拖到它的终点',
            ));
            await d.drag({ el: line('a'), ay: 0.78 }, plotAt(gd, minute(51), 0.78), { ms: 1700 });
            await d.wait(500);
            await d.drag({ el: line('b'), ay: 0.86 }, plotAt(gd, minute(79), 0.86), { ms: 1700 });
            if (!cursorAt('a', 51) || !cursorAt('b', 79)) throw new Error('guide: the cursors are not where they were dragged');
            await d.wait(500);
            const box = panel.querySelector('.cursor-info-box');
            const values = panel.querySelector('.cursor-info-values');
            await d.cam(box, 1.7, 800);
            d.say(say(
                'A and B, and between them: <b>ΔX</b>, about 28 minutes, and <b>ΔY</b>',
                'A et B, et entre eux : <b>ΔX</b>, environ 28 minutes, et <b>ΔY</b>',
                'A y B, y entre ellos: <b>ΔX</b>, unos 28 minutos, y <b>ΔY</b>',
                'A e B, e tra di essi: <b>ΔX</b>, circa 28 minuti, e <b>ΔY</b>',
                'A 和 B，以及两者之间的 <b>ΔX</b>（约 28 分钟）和 <b>ΔY</b>',
            ));
            await d.move({ el: values, ax: 0.78, ay: 0.5 });
            await d.wait(3200);

            // Ctrl held: the two cursors move as one, the same time apart.
            await d.cam(null, null, 700);
            d.say(say(
                '<b>Ctrl</b> + drag moves both cursors together',
                '<b>Ctrl</b> + glisser déplace les deux curseurs ensemble',
                '<b>Ctrl</b> + arrastrar mueve ambos cursores juntos',
                '<b>Ctrl</b> + trascina sposta entrambi i cursori insieme',
                '<b>Ctrl</b> + 拖动：两个光标一起移动',
            ));
            await d.drag({ el: line('a'), ay: 0.78 }, plotAt(gd, minute(11), 0.78), { ms: 1900, ctrl: true });
            if (!cursorAt('a', 11) || !cursorAt('b', 39)) throw new Error('guide: Ctrl + drag did not move the two cursors together');
            await d.move(plotArea(gd, 0.5, 0.93), 500);
            await d.wait(1800);
            await d.tap(panel.querySelector('.cursor-info-box .cursor-close-btn'), { after: 300 });

            // ── Σ ──
            d.say(say(
                '<b>Σ</b>: minimum, maximum, mean and RMS of each signal',
                '<b>Σ</b> : minimum, maximum, moyenne et RMS de chaque signal',
                '<b>Σ</b>: mínimo, máximo, media y RMS de cada señal',
                '<b>Σ</b>: minimo, massimo, media e RMS di ogni segnale',
                '<b>Σ</b>：每个信号的最小值、最大值、均值和 RMS',
            ));
            await d.cam({ el: toolbar, ax: 0.95 }, 1.6, 600);
            await d.tap(panel.querySelector('.panel-stats-btn'), { after: 150 });
            await d.cam(null, null, 250);
            if (!await d.modalOk({ read: 1600, after: 400 })) throw new Error('guide: no statistics');

            // ── Integral ──
            await d.cam({ el: toolbar, ax: 0.62 }, 1.5, 600);
            d.say(say(
                '<b>Analysis ▾</b> → Integral: power over time is energy',
                '<b>Analyse ▾</b> → Intégrale : une puissance dans le temps, c’est une énergie',
                '<b>Análisis ▾</b> → Integral: potencia en el tiempo es energía',
                '<b>Analisi ▾</b> → Integrale: una potenza nel tempo è un’energia',
                '<b>分析 ▾</b> → 积分：功率对时间积分就是能量',
            ));
            await d.analysis('integral');
            // The total the panel shows, in kW·h: the bar of the pane below.
            const energy = () => {
                const text = panel.querySelector('.integral-summary')?.textContent || '';
                // (written with the decimal mark of the language: 6.37 or 6,37)
                const found = text.match(/(\d+(?:[.,]\d+)?)\s*kW·h/);
                return found && !computing(d) ? Number(found[1].replace(',', '.')) : NaN;
            };
            const bars = () => plot()?.integralDiv;
            if (!await d.until(() => energy() > 20 && timePlot(d)?._fullLayout && bars()?._fullLayout, 10000)) throw new Error('guide: no integral');
            await d.cam(null, null, 800);
            d.say(say(
                'The whole record: <b>23 kW·h</b> delivered — the bar below',
                'Tout l’enregistrement : <b>23 kW·h</b> fournis — la barre en dessous',
                'Todo el registro: <b>23 kW·h</b> entregados — la barra de abajo',
                'Tutta la registrazione: <b>23 kW·h</b> forniti — la barra sotto',
                '整段记录：共输送 <b>23 kW·h</b>——见下方的柱',
            ));
            await d.move(plotArea(bars(), 0.95, 0.55));
            await d.wait(2400);

            const selection = panel.querySelector('.integral-options [data-analysis-range-full="false"]');
            await d.reveal(selection);
            d.say(say(
                '<b>Selection</b>: only the green stretch is integrated',
                '<b>Sélection</b> : seul le tronçon vert est intégré',
                '<b>Selección</b>: solo se integra el tramo verde',
                '<b>Selezione</b>: si integra solo il tratto verde',
                '<b>选区</b>：只对绿色区段积分',
            ));
            await d.tap(selection, { after: 400 });
            if (!await d.until(() => Number.isFinite(energy()) && timePlot(d)?._fullLayout, 8000)) throw new Error('guide: no integral of the selection');
            // The signal and its total, closer — before the edges move, so that
            // nothing else moves once the result is there.
            await d.cam([timePlot(d), bars()], 1.25, 800);
            d.say(say(
                'Drag its edges onto one pump stage',
                'Glissez ses bords sur un palier de la pompe',
                'Arrastre sus bordes sobre una etapa de la bomba',
                'Trascina i bordi su uno stadio della pompa',
                '把它的两条边拖到水泵的某一档上',
            ));
            await dragRangeEdge(d, 'x2', minute(80), { fy: 0.3 });
            await dragRangeEdge(d, 'x1', minute(50), { fy: 0.3 });
            // Half an hour at about 12.5 kW: a little over 6 kW·h.
            if (!await d.until(() => energy() > 5.5 && energy() < 7.5, 10000)) throw new Error('guide: the integral did not follow the selection');
            d.say(say(
                'Half an hour of that stage: <b>6.4 kW·h</b>',
                'Une demi-heure de ce palier : <b>6,4 kW·h</b>',
                'Media hora de esa etapa: <b>6,4 kW·h</b>',
                'Mezz’ora di quello stadio: <b>6,4 kW·h</b>',
                '这一档的半小时：<b>6.4 kW·h</b>',
            ));
            await d.park();
            await d.wait(3000);
        },
    },

    {
        id: 'modelica', g: 'tools', icon: '⚙', est: 36000,
        t: say('With OpenModelica and Dymola', 'Avec OpenModelica et Dymola', 'Con OpenModelica y Dymola', 'Con OpenModelica e Dymola', '配合 OpenModelica 与 Dymola'),
        d: say(
            'Drop the result of a simulation (<b>Model_res.mat</b>, <b>dsres.mat</b>) on the window. The model’s hierarchy, units and parameters are kept; a phase plot is two drags away; and after simulating again, <b>🔄</b> reloads the file and keeps every plot.',
            'Déposez le résultat d’une simulation (<b>Model_res.mat</b>, <b>dsres.mat</b>) sur la fenêtre. La hiérarchie du modèle, les unités et les paramètres sont conservés ; un plan de phase est à deux glissers ; et après une nouvelle simulation, <b>🔄</b> recharge le fichier en gardant tous les graphiques.',
            'Suelte el resultado de una simulación (<b>Model_res.mat</b>, <b>dsres.mat</b>) sobre la ventana. Se conservan la jerarquía del modelo, las unidades y los parámetros; un diagrama de fase está a dos arrastres; y tras simular de nuevo, <b>🔄</b> recarga el archivo y mantiene todos los gráficos.',
            'Rilascia il risultato di una simulazione (<b>Model_res.mat</b>, <b>dsres.mat</b>) sulla finestra. Gerarchia del modello, unità e parametri sono conservati; un diagramma di fase è a due trascinamenti; e dopo una nuova simulazione <b>🔄</b> ricarica il file mantenendo tutti i grafici.',
            '把仿真结果（<b>Model_res.mat</b>、<b>dsres.mat</b>）拖到窗口上。模型层级、单位和参数都会保留；拖两下就能得到相图；重新仿真后，<b>🔄</b> 会重新加载文件并保留所有图表。',
        ),
        async setup(d) {
            await d.loadBundledResult('examples/example-data.js', 'ExampleSimplePendulum_res.mat');
        },
        async run(d) {
            await d.cam(['#files-section', '#variables-tree'], 1.4, 600);
            d.say(say(
                'A pendulum simulated in OpenModelica: <b>…_res.mat</b>',
                'Un pendule simulé dans OpenModelica : <b>…_res.mat</b>',
                'Un péndulo simulado en OpenModelica: <b>…_res.mat</b>',
                'Un pendolo simulato in OpenModelica: <b>…_res.mat</b>',
                '在 OpenModelica 中仿真的单摆：<b>…_res.mat</b>',
            ));
            await d.move({ sel: '.file-entry.active .file-entry-name' });
            await d.wait(1800);
            d.say(say(
                'Variables with their units — and the model’s parameters',
                'Les variables avec leurs unités — et les paramètres du modèle',
                'Las variables con sus unidades — y los parámetros del modelo',
                'Le variabili con le loro unità — e i parametri del modello',
                '变量及其单位——还有模型参数',
            ));
            const theta = await d.variable('theta');
            await d.move({ el: theta, ax: 0.6 });
            await d.wait(900);
            const param = await d.variable('L');
            await d.move({ el: param, ax: 0.6 });
            await d.wait(1600);

            await d.cam(null, null, 800);
            d.say(say(
                'Drag variables onto a panel',
                'Glissez des variables sur un panneau',
                'Arrastre variables a un panel',
                'Trascina le variabili su un pannello',
                '把变量拖到面板上',
            ));
            await d.plot('theta');
            await d.plot('omega');
            await d.wait(1000);

            // A second panel, for a phase plot.
            const split = d.panel(0).querySelectorAll('.layout-panel-toolbar > .layout-toolbar-btn')[1];
            d.say(say(
                '<b>▶</b> splits the panel',
                '<b>▶</b> divise le panneau',
                '<b>▶</b> divide el panel',
                '<b>▶</b> divide il pannello',
                '<b>▶</b> 拆分面板',
            ));
            await d.tap(split);
            await d.until(() => d.panels().length === 2, 3000);
            await d.wait(700);
            d.say(say(
                '<b>2D</b>: a phase plot — drop X, then Y',
                '<b>2D</b> : un plan de phase — déposez X, puis Y',
                '<b>2D</b>: un diagrama de fase — suelte X y luego Y',
                '<b>2D</b>: un diagramma di fase — rilascia X, poi Y',
                '<b>2D</b>：相图——先拖入 X，再拖入 Y',
            ));
            await d.plotType('phase2d', 1);
            await d.wait(500);
            await d.plot('theta', 1, { ax: 0.5 });
            await d.plot('omega', 1, { ax: 0.5 });
            await d.until(() => d.panel(1).querySelector('.js-plotly-plot'), 4000);
            d.say(say(
                'The spiral of a damped pendulum',
                'La spirale d’un pendule amorti',
                'La espiral de un péndulo amortiguado',
                'La spirale di un pendolo smorzato',
                '阻尼单摆的螺旋轨迹',
            ));
            await d.wait(2200);

            await d.cam({ el: d.$('.top-bar-right'), ax: 0.3 }, 1.6, 800);
            d.say(say(
                'Simulated again? <b>🔄</b> reloads the result, plots kept',
                'Nouvelle simulation ? <b>🔄</b> recharge le résultat, graphiques conservés',
                '¿Simuló de nuevo? <b>🔄</b> recarga el resultado y conserva los gráficos',
                'Nuova simulazione? <b>🔄</b> ricarica il risultato, grafici mantenuti',
                '重新仿真了？<b>🔄</b> 重新加载结果，图表保留',
            ));
            await d.move('#reload-file');
            await d.wait(2400);
        },
    },

    {
        id: 'load-as-new', g: 'tools', icon: '⧉', est: 75000,
        t: say('Modelica: compare runs of a simulation', 'Modelica : comparer des exécutions',
            'Modelica: comparar corridas de una simulación', 'Modelica: confrontare esecuzioni di una simulazione',
            'Modelica：比较多次仿真运行'),
        d: say(
            'A simulation writes its result over the previous one. The switch next to <b>🔄</b> turns Reload into <b>Reload as new</b>: the run that was loaded is kept as another version instead of being replaced. Then <b>⧉</b>, in the toolbar of the panel, draws the variables already plotted from every loaded file — one curve per run, in one plot.',
            'Une simulation écrit son résultat par-dessus le précédent. L’interrupteur à côté de <b>🔄</b> transforme Recharger en <b>Recharger comme nouvelle version</b> : l’exécution déjà chargée est conservée au lieu d’être remplacée. Ensuite <b>⧉</b>, dans la barre du panneau, trace les variables déjà affichées depuis tous les fichiers chargés — une courbe par exécution, dans un seul graphique.',
            'Una simulación escribe su resultado encima del anterior. El interruptor junto a <b>🔄</b> convierte Recargar en <b>Recargar como nueva versión</b>: la corrida ya cargada se conserva en vez de reemplazarse. Después <b>⧉</b>, en la barra del panel, dibuja las variables ya graficadas desde todos los archivos cargados — una curva por corrida, en un solo gráfico.',
            'Una simulazione scrive il suo risultato sopra il precedente. L’interruttore accanto a <b>🔄</b> trasforma Ricarica in <b>Ricarica come nuova versione</b>: l’esecuzione già caricata viene conservata invece di essere sostituita. Poi <b>⧉</b>, nella barra del pannello, traccia le variabili già mostrate da tutti i file caricati — una curva per esecuzione, in un solo grafico.',
            '仿真会把结果覆盖在上一次之上。<b>🔄</b> 旁边的开关把“重新加载”变成<b>作为新版本重新加载</b>：已加载的那次运行会被保留，而不是被替换。然后用面板工具栏里的 <b>⧉</b>，把已绘制的变量从所有已加载文件中一并画出——每次运行一条曲线，同在一张图上。',
        ),
        async setup(d) {
            // Three runs of ExampleSimplePendulum with more and more damping,
            // computed here and written as OpenModelica result files
            // (guide-om-result.js): nothing is downloaded.
            d.runs = PENDULUM_RUNS.map((b) => pendulumResultMat({ b }));
            d.om();
        },
        async run(d) {
            const om = d.om();
            const file = 'ExampleSimplePendulum_res.mat';
            const compareButton = () => d.panel(0).querySelector('.compare-files-btn');

            // ── The first run, in the simulation tool ──
            om.show();
            await d.wait(700);
            d.say(say(
                'A model in OpenModelica — <b>Simulate</b>',
                'Un modèle dans OpenModelica — <b>Simulate</b>',
                'Un modelo en OpenModelica — <b>Simulate</b>',
                'Un modello in OpenModelica — <b>Simulate</b>',
                'OpenModelica 中的一个模型——<b>Simulate</b>',
            ));
            await d.cam(om.el.simulate, 2.2, 700);
            await d.tap(om.el.simulate, { after: 400 });

            d.say(say(
                'It is translated to C, compiled, and then run',
                'Il est traduit en C, compilé, puis exécuté',
                'Se traduce a C, se compila y luego se ejecuta',
                'Viene tradotto in C, compilato e poi eseguito',
                '先翻译成 C、编译，然后运行',
            ));
            await d.cam(om.el.messages, 1.5, 600);
            om.tab('Compilation');
            om.progress(8, 'Compiling ExampleSimplePendulum. Please wait for a while.');
            for (const [i, line] of om.COMPILE_LINES.entries()) {
                om.line(line);
                om.progress(Math.min(70, 8 + i * 8), 'Compiling ExampleSimplePendulum. Please wait for a while.');
                await d.wait(290);
            }
            om.tab('Output');
            om.progress(86, 'Running simulation of ExampleSimplePendulum. Please wait for a while.');
            for (const line of om.OUTPUT_LINES) {
                om.line(line);
                await d.wait(320);
            }
            om.progress(100, 'Simulation of ExampleSimplePendulum finished.');
            await d.wait(550);

            om.perspective('plotting');
            om.curve(0.1);
            d.say(say(
                'The result is a file: <b>ExampleSimplePendulum_res.mat</b>',
                'Le résultat est un fichier : <b>ExampleSimplePendulum_res.mat</b>',
                'El resultado es un archivo: <b>ExampleSimplePendulum_res.mat</b>',
                'Il risultato è un file: <b>ExampleSimplePendulum_res.mat</b>',
                '结果就是一个文件：<b>ExampleSimplePendulum_res.mat</b>',
            ));
            await d.cam(om.el.variables, 1.5, 700);
            await d.wait(1100);

            // ── That file, here ──
            await d.cam(null, null, 500);
            om.hide();
            await d.wait(600);
            d.say(say(
                'Open that file here',
                'Ouvrez ce fichier ici',
                'Abra ese archivo aquí',
                'Apri quel file qui',
                '在这里打开那个文件',
            ));
            const picker = d.fileDialog();
            const openButton = d.$('#file-select-btn') || d.$('#load-new-file');
            await d.cam(openButton, 2.4, 600);
            await d.tap(openButton, { after: 350 });
            await d.cam(null, null, 300);
            picker.show();
            await d.wait(700);
            d.say(say(
                'The result of the run, among what the build left',
                'Le résultat de l’exécution, parmi ce qu’a laissé la compilation',
                'El resultado de la corrida, entre lo que dejó la compilación',
                'Il risultato dell’esecuzione, tra ciò che ha lasciato la compilazione',
                '这次运行的结果，就在编译留下的文件里',
            ));
            await d.tap(picker.row(file), { after: 250 });
            picker.select(file);
            await d.wait(550);
            await d.tap(picker.el.open, { after: 250 });
            picker.hide();
            await d.wait(400);
            await d.loadFile(file, d.runs[0]);
            await d.plot('theta');
            await d.until(() => d.panel(0).querySelector('.js-plotly-plot'), 8000);
            await d.wait(900);

            // ── Another run: a parameter changed, no compiling ──
            // The third run is the second one again, so it is played faster:
            // by then the viewer knows where this is going.
            for (const round of [1, 2]) {
                const damping = PENDULUM_RUNS[round];
                const pace = round === 1 ? 1 : 0.7;
                const w = (ms) => d.wait(Math.round(ms * pace));
                om.show();
                om.perspective('plotting');
                await w(600);
                d.say(round === 1 ? say(
                    'Back in OpenModelica: change a parameter',
                    'De retour dans OpenModelica : changez un paramètre',
                    'De vuelta en OpenModelica: cambie un parámetro',
                    'Di nuovo in OpenModelica: cambia un parametro',
                    '回到 OpenModelica：改一个参数',
                ) : say(
                    'A third run, with more damping again',
                    'Une troisième exécution, encore plus amortie',
                    'Una tercera corrida, con más amortiguación',
                    'Una terza esecuzione, ancora più smorzata',
                    '第三次运行，阻尼再大一些',
                ));
                await d.cam(om.el.damping, 3, Math.round(700 * pace));
                await d.move(om.el.damping);
                om.value('b', '', true);
                for (const text of [String(damping)[0], String(damping).slice(0, 2), String(damping)]) {
                    om.value('b', text, true);
                    await w(230);
                }
                await w(400);
                om.value('b', String(damping), false);

                d.say(say(
                    'Right button on the result: <b>Re-simulate</b>',
                    'Bouton droit sur le résultat : <b>Re-simulate</b>',
                    'Botón derecho sobre el resultado: <b>Re-simulate</b>',
                    'Tasto destro sul risultato: <b>Re-simulate</b>',
                    '在结果上点右键：<b>Re-simulate</b>',
                ));
                await d.cam(om.el.variables, 1.5, Math.round(600 * pace));
                await d.move(om.el.resultRoot);
                om.menu(true);
                await w(650);
                await d.tap(om.el.resimulateItem, { after: Math.round(250 * pace) });
                om.menu(false);

                d.say(say(
                    'Only the run is repeated — nothing is compiled again',
                    'Seule l’exécution est refaite — rien n’est recompilé',
                    'Sólo se repite la ejecución — no se compila de nuevo',
                    'Viene ripetuta solo l’esecuzione — non si ricompila',
                    '只重复运行——不再编译',
                ));
                await d.cam(om.el.messages, 1.5, Math.round(600 * pace));
                om.tab('Output');
                om.progress(45, 'Running simulation of ExampleSimplePendulum. Please wait for a while.');
                for (const line of om.OUTPUT_LINES) {
                    om.line(line);
                    await w(300);
                }
                om.progress(100, 'Simulation of ExampleSimplePendulum finished.');
                om.curve(damping);
                await w(450);
                await d.cam(om.el.plot, 1.2, Math.round(600 * pace));
                await w(900);

                // ── Reload as new: the previous run is kept ──
                await d.cam(null, null, 450);
                om.hide();
                // The file on disk is the one the new run has just written.
                d.restage(d.runs[round], file);
                await w(500);
                if (round === 1) {
                    d.say(say(
                        'The file was overwritten. The switch: <b>AS NEW</b>',
                        'Le fichier a été écrasé. L’interrupteur : <b>AS NEW</b>',
                        'El archivo se sobrescribió. El interruptor: <b>AS NEW</b>',
                        'Il file è stato sovrascritto. L’interruttore: <b>AS NEW</b>',
                        '文件被覆盖了。这个开关：<b>AS NEW</b>',
                    ));
                    await d.cam('.reload-file-split', 2.6, 700);
                    await d.tap('#reload-as-version-toggle', { after: 350 });
                    await d.until(() => d.app.reloadAsNewVersionMode, 2000);
                    await d.wait(500);
                } else {
                    await d.cam('.reload-file-split', 2.6, 500);
                }
                d.say(say(
                    '<b>🔄</b> keeps the run that was loaded, and adds the new one',
                    '<b>🔄</b> conserve l’exécution chargée et ajoute la nouvelle',
                    '<b>🔄</b> conserva la corrida cargada y agrega la nueva',
                    '<b>🔄</b> conserva l’esecuzione caricata e aggiunge la nuova',
                    '<b>🔄</b> 保留已加载的那次运行，并加入新的一次',
                ));
                await d.tap('#reload-file', { after: 150 });
                // Out of the zoom on the button at once: what answers is a
                // dialog in the middle of the window, not the button.
                await d.cam(null, null, 250);
                await d.modalOk({ read: Math.round(1600 * pace), after: 450 });
                await d.cam('#files-section', 1.5, 600);
                await w(800);

                // ── One plot, one curve per run ──
                d.say(say(
                    '<b>⧉</b> draws what is plotted, from every file',
                    '<b>⧉</b> trace ce qui est affiché, depuis tous les fichiers',
                    '<b>⧉</b> dibuja lo que está graficado, desde todos los archivos',
                    '<b>⧉</b> traccia ciò che è mostrato, da tutti i file',
                    '<b>⧉</b> 把已绘制的内容从所有文件中一并画出',
                ));
                await d.cam(compareButton(), 2.4, Math.round(700 * pace));
                await d.tap(compareButton(), { after: 150 });
                await d.cam(null, null, 250);
                await d.modalOk({ read: Math.round(1300 * pace), after: 450 });
                await d.cam(null, null, 600);
                await w(1300);
            }

            d.say(say(
                'Three runs of one model, one plot',
                'Trois exécutions d’un modèle, un seul graphique',
                'Tres corridas de un modelo, un solo gráfico',
                'Tre esecuzioni di un modello, un solo grafico',
                '同一模型的三次运行，一张图',
            ));
            await d.wait(1800);
        },
    },

    {
        id: 'pypsa', g: 'tools', icon: '⚡', est: 38000,
        t: say('With PyPSA', 'Avec PyPSA', 'Con PyPSA', 'Con PyPSA', '配合 PyPSA'),
        d: say(
            'Save a network with <b>n.export_to_netcdf("network.nc")</b> and drop the file on the window. Every component — buses, generators, lines, loads, storage — is a folder with its time series and its static attributes, ready to plot without writing a line of matplotlib.',
            'Enregistrez un réseau avec <b>n.export_to_netcdf("network.nc")</b> et déposez le fichier sur la fenêtre. Chaque composant — nœuds, générateurs, lignes, charges, stockage — est un dossier avec ses séries temporelles et ses attributs statiques, prêt à tracer sans une ligne de matplotlib.',
            'Guarde una red con <b>n.export_to_netcdf("network.nc")</b> y suelte el archivo sobre la ventana. Cada componente — nodos, generadores, líneas, cargas, almacenamiento — es una carpeta con sus series temporales y sus atributos estáticos, lista para graficar sin escribir una línea de matplotlib.',
            'Salva una rete con <b>n.export_to_netcdf("network.nc")</b> e rilascia il file sulla finestra. Ogni componente — nodi, generatori, linee, carichi, accumulo — è una cartella con le sue serie temporali e i suoi attributi statici, pronta da tracciare senza una riga di matplotlib.',
            '用 <b>n.export_to_netcdf("network.nc")</b> 保存网络，然后把文件拖到窗口上。每个组件——节点、发电机、线路、负荷、储能——都是一个文件夹，包含其时间序列和静态属性，无需写一行 matplotlib 即可绘图。',
        ),
        async setup(d) {
            await d.loadPublic('examples/guide/island_grid.nc');
        },
        async run(d) {
            await d.cam(['#files-section', '#variables-tree'], 1.4, 600);
            d.say(say(
                'A network saved with <b>n.export_to_netcdf()</b>',
                'Un réseau enregistré avec <b>n.export_to_netcdf()</b>',
                'Una red guardada con <b>n.export_to_netcdf()</b>',
                'Una rete salvata con <b>n.export_to_netcdf()</b>',
                '用 <b>n.export_to_netcdf()</b> 保存的网络',
            ));
            await d.move({ sel: '.file-entry.active .file-entry-name' });
            await d.wait(1900);
            d.say(say(
                'One folder per component',
                'Un dossier par composant',
                'Una carpeta por componente',
                'Una cartella per componente',
                '每个组件一个文件夹',
            ));
            await d.folder('Generators');
            await d.wait(600);
            await d.folder('Solar farm');
            await d.wait(500);
            d.say(say(
                'Its time series, and its <b>static attributes</b>',
                'Ses séries temporelles, et ses <b>attributs statiques</b>',
                'Sus series temporales y sus <b>atributos estáticos</b>',
                'Le sue serie temporali e i suoi <b>attributi statici</b>',
                '它的时间序列，以及<b>静态属性</b>',
            ));
            await d.folder('Static attributes');
            await d.wait(1900);
            await d.folder('Static attributes');

            await d.cam(null, null, 800);
            d.say(say(
                'Dispatch of the week: drag <b>p</b> of each generator',
                'Production de la semaine : glissez <b>p</b> de chaque générateur',
                'Despacho de la semana: arrastre <b>p</b> de cada generador',
                'Dispacciamento della settimana: trascina <b>p</b> di ogni generatore',
                '一周的出力：把每台发电机的 <b>p</b> 拖进来',
            ));
            await d.plot('pypsa:generators/Solar%20farm/p', 0, { label: 'Solar farm · p' });
            await d.folder('Solar farm');
            await d.folder('Wind park');
            await d.plot('pypsa:generators/Wind%20park/p', 0, { label: 'Wind park · p' });
            await d.folder('Wind park');
            await d.folder('Diesel plant');
            await d.plot('pypsa:generators/Diesel%20plant/p', 0, { label: 'Diesel plant · p' });
            await d.folder('Diesel plant');
            await d.wait(900);

            const view = d.panel(0).querySelector('.panel-view-btn');
            d.say(say(
                '<b>View ▾ → Stack</b>: who covers the demand, hour by hour',
                '<b>Vue ▾ → Empiler</b> : qui couvre la demande, heure par heure',
                '<b>Vista ▾ → Apilar</b>: quién cubre la demanda, hora por hora',
                '<b>Vista ▾ → Impila</b>: chi copre la domanda, ora per ora',
                '<b>视图 ▾ → 堆叠</b>：逐小时看谁在满足负荷',
            ));
            await d.tap(view);
            await d.until(() => d.$('.timeseries-marks-menu .marks-menu-item[data-mark="stack"]'), 2000);
            await d.wait(500);
            await d.tap('.timeseries-marks-menu .marks-menu-item[data-mark="stack"]');
            await d.wait(400);
            if (d.$('.timeseries-marks-menu')) await d.tap(view);
            await d.wait(2200);

            // The battery, on a panel of its own.
            const split = d.panel(0).querySelectorAll('.layout-panel-toolbar > .layout-toolbar-btn')[2];
            d.say(say(
                'And the battery below: <b>state_of_charge</b>',
                'Et la batterie en dessous : <b>state_of_charge</b>',
                'Y la batería debajo: <b>state_of_charge</b>',
                'E la batteria sotto: <b>state_of_charge</b>',
                '下方是电池：<b>state_of_charge</b>',
            ));
            await d.tap(split);
            await d.until(() => d.panels().length === 2, 3000);
            await d.folder('Generators');
            await d.folder('Storage Units');
            await d.folder('Battery');
            await d.plot('pypsa:storage_units/Battery/state_of_charge', 1, { label: 'Battery · state_of_charge' });
            await d.wait(2200);
        },
    },

    {
        id: 'era5-maps', g: 'tools', icon: '⊞', est: 72000,
        t: say('With ERA5 and other grids', 'Avec ERA5 et autres grilles', 'Con ERA5 y otras grillas', 'Con ERA5 e altre griglie', '配合 ERA5 等网格数据'),
        d: say(
            'A netCDF of a model or a reanalysis — ERA5 from the Copernicus CDS, WRF, a CMIP run — opens on a <b>map</b>, not as ten thousand loose series. Choose the variable, play the time, and take the series of a point, or the average of a box, into the plots where the FFT, the fits and the cursors are.',
            'Un netCDF de modèle ou de réanalyse — ERA5 du CDS Copernicus, WRF, une simulation CMIP — s’ouvre sur une <b>carte</b>, et non en dix mille séries éparses. Choisissez la variable, lancez le temps, puis emportez la série d’un point, ou la moyenne d’une zone, vers les graphiques où sont la FFT, les ajustements et les curseurs.',
            'Un netCDF de un modelo o de un reanálisis — ERA5 del CDS de Copernicus, WRF, una corrida CMIP — abre en un <b>mapa</b>, no en diez mil series sueltas. Elija la variable, reproduzca el tiempo y lleve la serie de un punto, o el promedio de una zona, a los gráficos donde están la FFT, los ajustes y los cursores.',
            'Un netCDF di un modello o di una rianalisi — ERA5 dal CDS di Copernicus, WRF, una corsa CMIP — si apre su una <b>mappa</b>, non in diecimila serie sparse. Scegli la variabile, avvia il tempo e porta la serie di un punto, o la media di un’area, nei grafici dove stanno FFT, fit e cursori.',
            '模式或再分析的 netCDF——Copernicus CDS 的 ERA5、WRF、CMIP 试验——会打开为一张<b>地图</b>，而不是上万条零散序列。选择变量、播放时间，再把某一点的序列或某片区域的平均值送进图表，那里有 FFT、拟合和游标。',
        ),
        async setup(d) {
            await d.loadPublic('examples/guide/era5_argentina.nc');
            await d.until(() => d.$('#gridded-view:not([hidden]) .gridded-map .main-svg'), 20000);
        },
        async run(d) {
            const map = () => d.$('#gridded-view .gridded-map');
            // The map view names an extraction's series after its place and
            // variable: the first point's 2 m temperature.
            const POINT_SERIES = 'P1_t2m';
            // The place of an extraction is written in coordinates, which no
            // language translates: the way to find its row, and its folder,
            // without naming them.
            const placeRow = () => d.$$('#variables-tree .tree-item')
                .find((e) => /34\.5°S 58\.5°W/.test(e.textContent));
            const seriesRow = () => d.$$('#variables-tree .tree-item')
                .find((e) => e.dataset.varName === POINT_SERIES);
            // A row of a closed folder is in the tree but not on screen, and a
            // drag has to start where the pointer can be seen: open the folder
            // this row sits in (its node's parent node is that folder).
            const onScreen = (row) => !!row?.getClientRects().length;
            const openFolderOf = async (row) => {
                const folder = row?.closest('.tree-node')?.parentElement?.closest('.tree-node');
                const head = folder?.querySelector('.tree-item');
                if (head) await d.tap({ el: head.querySelector('.tree-label') || head });
            };

            await d.cam(['#files-section'], 1.4, 600);
            d.say(say(
                'ERA5 over Argentina, as the Copernicus CDS writes it',
                'ERA5 sur l’Argentine, tel que l’écrit le CDS Copernicus',
                'ERA5 sobre Argentina, tal como lo escribe el CDS de Copernicus',
                'ERA5 sull’Argentina, come lo scrive il CDS di Copernicus',
                '阿根廷上空的 ERA5，正是 Copernicus CDS 写出的样子',
            ));
            await d.move({ sel: '.file-entry.active .file-entry-name' });
            await d.wait(1600);

            await d.cam(null, null, 700);
            d.say(say(
                'It opens on a map: no series to pick first',
                'Il s’ouvre sur une carte : aucune série à choisir d’abord',
                'Abre en un mapa: no hay que elegir series primero',
                'Si apre su una mappa: nessuna serie da scegliere prima',
                '它直接打开为地图：无需先挑选序列',
            ));
            await d.wait(1500);

            d.say(say(
                'Every variable of the file, at the top of the panel',
                'Toutes les variables du fichier, en haut du panneau',
                'Todas las variables del archivo, arriba del panel',
                'Tutte le variabili del file, in cima al pannello',
                '文件里的每个变量，都在面板顶部',
            ));
            await d.choose('#gridded-view [data-role="variable"]', '/t2m');
            await d.wait(700);

            // ── The week, played and then scrubbed by hand ──
            d.say(say(
                'A week of maps, eight a day: <b>▶</b>',
                'Une semaine de cartes, huit par jour : <b>▶</b>',
                'Una semana de mapas, ocho por día: <b>▶</b>',
                'Una settimana di mappe, otto al giorno: <b>▶</b>',
                '一周的地图，每天八张：<b>▶</b>',
            ));
            await d.choose('#gridded-view [data-role="speed"]', '8');
            await d.tap('#gridded-view [data-step="play"]');
            await d.wait(3000);
            d.say(say(
                'On the 2nd the cold air climbs from Patagonia',
                'Le 2, l’air froid remonte de Patagonie',
                'El día 2 el aire frío sube desde la Patagonia',
                'Il giorno 2 l’aria fredda risale dalla Patagonia',
                '2 日，冷空气自巴塔哥尼亚北上',
            ));
            await d.wait(5000);
            if (d.$('#gridded-view [data-step="play"]')?.dataset.icon === 'pause') {
                await d.tap('#gridded-view [data-step="play"]');
            }
            d.say(say(
                'Or slide the time by hand',
                'Ou faites glisser le temps à la main',
                'O deslice el tiempo a mano',
                'Oppure scorri il tempo a mano',
                '也可以手动拖动时间',
            ));
            await d.slide('#gridded-view [data-role="time"]', 12, { ms: 1500 });
            await d.wait(900);

            // ── A point ──
            d.say(say(
                'The <b>Point</b> tool reads one cell: here, Buenos Aires',
                'L’outil <b>Point</b> lit une maille : ici, Buenos Aires',
                'La herramienta <b>Punto</b> lee una celda: acá, Buenos Aires',
                'Lo strumento <b>Punto</b> legge una cella: qui, Buenos Aires',
                '<b>点</b>工具读取一个网格单元：这里是布宜诺斯艾利斯',
            ));
            await d.tap('#gridded-view [data-mode="point"]');
            await d.wait(400);
            await d.tap(mapPoint(map(), -58.5, -34.5));
            await d.wait(1600);

            d.say(say(
                'Extract it: every step of that cell becomes a series',
                'Extrayez-la : chaque pas de cette maille devient une série',
                'Extraerla: cada paso de esa celda se vuelve una serie',
                'Estraila: ogni passo di quella cella diventa una serie',
                '提取之后，该单元的每个时次就构成一条序列',
            ));
            await d.tap('#gridded-view [data-action="extract-point"]');
            // `until` only reports, so the demo says out loud what it could not
            // do: e2e:guide fails on a throw, not on a caption that lies.
            const extracted = await d.until(() => /34\.5°S 58\.5°W/.test(
                d.$('#gridded-view [data-role="results-body"]')?.textContent || ''), 15000);
            if (!extracted) throw new Error('guide: the point over Buenos Aires was not extracted');

            // ── Its curve, without leaving the map ──
            const preview = await d.until(() => !d.$('#gridded-view [data-role="preview"]')?.hidden, 10000);
            if (!preview) throw new Error('guide: the preview of the extracted series did not open');
            d.say(say(
                'Its curve is right there, under the map',
                'Sa courbe est là, sous la carte',
                'Su curva queda ahí, bajo el mapa',
                'La sua curva è lì, sotto la mappa',
                '它的曲线就在地图下方',
            ));
            await d.move({ sel: '#gridded-view [data-role="preview-chart"]', ax: 0.45 });
            await d.wait(2000);

            // Hiding it gives the map its height back — which is what the box
            // about to be drawn needs.
            const toggle = '#gridded-view .gridded-panel [data-action="toggle-results"]';
            d.say(say(
                '<b>Hide</b> gives the map its height back',
                '<b>Masquer</b> rend à la carte sa hauteur',
                '<b>Ocultar</b> le devuelve al mapa su altura',
                '<b>Nascondi</b> restituisce alla mappa la sua altezza',
                '<b>隐藏</b>后地图恢复原来的高度',
            ));
            await d.tap(toggle);
            await d.wait(1100);

            // ── A box ──
            d.say(say(
                'The <b>Region</b> tool: a box over the Pampa',
                'L’outil <b>Zone</b> : un rectangle sur la Pampa',
                'La herramienta <b>Región</b>: un rectángulo sobre la Pampa',
                'Lo strumento <b>Regione</b>: un rettangolo sulla Pampa',
                '<b>区域</b>工具：在潘帕草原上框一个矩形',
            ));
            await d.tap('#gridded-view [data-mode="region"]');
            await d.wait(400);
            await d.drag(mapPoint(map(), -66, -31), mapPoint(map(), -58, -38), { ms: 1300 });
            await d.wait(700);
            d.say(say(
                'Its mean, minimum and maximum, weighted by cos(latitude)',
                'Sa moyenne, son minimum et son maximum, pondérés par cos(latitude)',
                'Su media, su mínimo y su máximo, ponderados por cos(latitud)',
                'La sua media, il minimo e il massimo, pesati per cos(latitudine)',
                '它的平均、最小与最大值，按 cos(纬度) 加权',
            ));
            await d.tap('#gridded-view [data-action="extract-region"]');
            const region = await d.until(() => d.$$('#gridded-view .gridded-result').length >= 2, 30000);
            if (!region) throw new Error('guide: the region was not extracted');
            await d.wait(1200);

            d.say(say(
                '<b>Show</b>: the point and the box, still on the map',
                '<b>Afficher</b> : le point et la zone, toujours sur la carte',
                '<b>Mostrar</b>: el punto y la caja, sin salir del mapa',
                '<b>Mostra</b>: il punto e l’area, sempre sulla mappa',
                '<b>显示</b>：点与区域，仍在地图上',
            ));
            await d.tap(toggle);
            await d.wait(2600);

            // ── Both of them in the tree ──
            d.say(say(
                'Both are in the tree, under <b>Extractions</b>',
                'Les deux sont dans l’arbre, sous <b>Extractions</b>',
                'Las dos están en el árbol, bajo <b>Extracciones</b>',
                'Entrambe sono nell’albero, sotto <b>Estrazioni</b>',
                '两者都在左侧的树里，位于<b>提取</b>之下',
            ));
            await d.cam(['#files-section', '#variables-tree'], 1.35, 700);
            if (!onScreen(placeRow())) await openFolderOf(placeRow());
            if (!onScreen(placeRow())) throw new Error('guide: the extractions are not in the tree');
            await d.move({ el: placeRow() });
            await d.wait(1800);

            d.say(say(
                'Each place is a folder: open it for its series',
                'Chaque lieu est un dossier : ouvrez-le pour ses séries',
                'Cada lugar es una carpeta: ábrala para ver sus series',
                'Ogni luogo è una cartella: aprila per le sue serie',
                '每个地点都是一个文件夹：打开它就能看到序列',
            ));
            if (!onScreen(seriesRow())) await openFolderOf(seriesRow());
            if (!onScreen(seriesRow())) throw new Error('guide: the extracted series is not on screen');
            await d.move({ el: seriesRow() });
            await d.wait(2000);
            await d.cam(null, null, 700);

            // ── Out of the map, into the plots ──
            d.say(say(
                '<b>Close map</b>: the file stays, and so do they',
                '<b>Fermer la carte</b> : le fichier reste, elles aussi',
                '<b>Cerrar mapa</b>: el archivo queda, y ellas también',
                '<b>Chiudi mappa</b>: il file resta, e anche loro',
                '<b>关闭地图</b>：文件还在，它们也在',
            ));
            await d.tap('#gridded-view [data-action="close"]');
            const closed = await d.until(() => d.$('#gridded-view')?.hidden, 10000);
            if (!closed) throw new Error('guide: the map did not close');
            await d.wait(900);

            d.say(say(
                'Drag one onto a panel, like any other series',
                'Glissez-en une sur un panneau, comme toute autre série',
                'Arrastre una a un panel, como cualquier otra serie',
                'Trascinane una su un pannello, come ogni altra serie',
                '把其中一条拖到面板上，和普通序列一样',
            ));
            // Closing the map redraws the tree, so the folder may be shut again.
            if (!onScreen(seriesRow())) await openFolderOf(seriesRow());
            if (!onScreen(seriesRow())) throw new Error('guide: nothing visible to drag onto the panel');
            await d.plot(POINT_SERIES, 0, { label: 'P1 · t2m' });
            const drawn = await d.until(() => d.$('.layout-panel .js-plotly-plot'), 20000);
            if (!drawn) throw new Error('guide: the extracted series did not reach the plots');
            await d.wait(1600);

            // ── And an analysis on it ──
            d.say(say(
                'And a <b>temporal profile</b> over it',
                'Et un <b>profil temporel</b> dessus',
                'Y encima un <b>perfil temporal</b>',
                'E sopra un <b>profilo temporale</b>',
                '再对它做一个<b>时间廓线</b>',
            ));
            await d.analysis('temporal-profile', 0);
            await d.wait(2600);
            d.say(say(
                'Seven days folded into one: the daily cycle',
                'Sept jours repliés en un seul : le cycle diurne',
                'Siete días plegados en uno: el ciclo diario',
                'Sette giorni ripiegati in uno: il ciclo diurno',
                '七天叠成一天：日变化',
            ));
            await d.park(600);
            await d.wait(2400);
        },
    },

    {
        id: 'live-update', g: 'tools', icon: '⏺', est: 42000, below: 124,
        t: say('Live Update: a file still being written', 'Live Update : un fichier encore en cours d’écriture', 'Live Update: un archivo que aún se está escribiendo', 'Live Update: un file ancora in scrittura', '实时更新：仍在写入的文件'),
        d: say(
            'A data logger keeps adding rows to its CSV while you look at it. In the <b>Full Desktop</b> edition, <b>Live Update</b> follows the file: every few seconds it reads only the rows that were added and extends every plot of it — time series and dashboards together — without reloading. Here the logger is a simulated program, in its own window under the app; what follows its file is the app’s own Live Update.',
            'Un enregistreur ajoute des lignes à son CSV pendant que vous le regardez. Dans l’édition <b>Full Desktop</b>, <b>Live Update</b> suit le fichier : toutes les quelques secondes il ne lit que les lignes ajoutées et prolonge tous ses graphiques — séries temporelles et tableaux de bord ensemble — sans recharger. Ici l’enregistreur est un programme simulé, dans sa propre fenêtre sous l’application ; ce qui suit son fichier est le vrai Live Update de l’application.',
            'Un registrador sigue agregando filas a su CSV mientras usted lo mira. En la edición <b>Full Desktop</b>, <b>Live Update</b> sigue el archivo: cada pocos segundos lee solo las filas agregadas y prolonga todos sus gráficos — series temporales y dashboards a la vez — sin recargar. Aquí el registrador es un programa simulado, en su propia ventana bajo la app; lo que sigue su archivo es el Live Update real de la app.',
            'Un data logger continua ad aggiungere righe al suo CSV mentre lo guardi. Nell’edizione <b>Full Desktop</b>, <b>Live Update</b> segue il file: ogni pochi secondi legge solo le righe aggiunte e prolunga tutti i suoi grafici — serie temporali e dashboard insieme — senza ricaricare. Qui il logger è un programma simulato, in una finestra propria sotto l’app; a seguirne il file è il vero Live Update dell’app.',
            '数据记录仪在你查看 CSV 的同时仍在往里追加数据行。在<b>完整桌面版（Full Desktop）</b>中，<b>实时更新</b>会跟随该文件：每隔几秒只读取新增的行，并延长它的所有图表——时间序列和仪表板一起更新——无需重新加载。这里的记录仪是一个模拟程序，位于应用下方它自己的窗口中；跟随其文件的则是应用真正的实时更新功能。',
        ),
        async setup(d) {
            // The logger and its file (guide-live-logger.js): a stand-in, like
            // the simulation tool of "Load as new" — a program of its own, in
            // its own window under the app's (`below`), whose title bar says
            // it is simulated. The file is what it has written so far, and the
            // app is given the path it would have on a disk — which is what
            // the desktop edition knows of a file it opens.
            const logger = d.liveLogger({
                title: d.L(say('Data logger — simulated', 'Enregistreur de données — simulé', 'Registrador de datos — simulado', 'Data logger — simulato', '数据记录仪——模拟')),
                writing: d.L(say('writing to', 'écrit dans', 'escribe en', 'scrive su', '正在写入')),
                rows: d.L(say('rows', 'lignes', 'filas', 'righe', '行')),
                name: 'line_3.csv', path: 'D:\\logs\\line_3.csv', channels: LINE_CHANNELS,
            });
            d.line = { row: processLine(), eventAt: Infinity, on: false };
            logger.header(LINE_HEADER);
            logger.write(Array.from({ length: 60 }, (_, i) => d.line.row(i)));
            await d.loadFile(logger.name, logger.bytes(), { localPath: logger.path });
        },
        async run(d) {
            const logger = d.liveLogger();
            const line = d.line;
            const app = d.app;
            const fileId = app.activeFileId;
            const loaded = () => app._liveUpdateRowCount(fileId);
            const NAMES = LINE_CHANNELS.map((ch) => ch.name);

            // The logger writes four rows a second from now to the end of the
            // demo, whatever the app is doing — on the demo's clock, so Pause
            // stops it as it stops everything else.
            line.on = true;
            logger.recording(true);
            (async () => {
                while (line.on) {
                    logger.write([line.row(logger.rows(), line.eventAt)]);
                    await d.wait(250);
                }
            })().catch(() => { /* the demo was closed */ });

            // First the other program: the window under the app's.
            await d.cam(logger.area(), 1.7, 700);
            d.say(say(
                'Another program, a data logger, is writing <b>line_3.csv</b>, row after row',
                'Un autre programme, un enregistreur, écrit <b>line_3.csv</b>, ligne après ligne',
                'Otro programa, un registrador de datos, escribe <b>line_3.csv</b>, fila tras fila',
                'Un altro programma, un data logger, scrive <b>line_3.csv</b>, riga dopo riga',
                '另一个程序——数据记录仪——正在一行一行地写入 <b>line_3.csv</b>',
            ));
            await d.wait(3000);

            // ── The file as it was when it was opened ──
            await d.cam(null, null, 700);
            d.say(say(
                'In the app, the file as it was when it was opened: three channels',
                'Dans l’application, le fichier tel qu’il était à l’ouverture : trois voies',
                'En la app, el archivo tal como estaba al abrirlo: tres canales',
                'Nell’app, il file com’era all’apertura: tre canali',
                '在应用里，文件还是打开时的样子：三个通道',
            ));
            await d.select(NAMES);
            await d.plot(NAMES[0], 0, { label: NAMES.join(', ') });
            await d.until(() => d.panel(0).querySelector('.js-plotly-plot')?._fullLayout, 6000);
            await d.wait(700);

            const split = d.panel(0).querySelectorAll('.layout-panel-toolbar > .layout-toolbar-btn')[1];
            d.say(say(
                'A second panel, as a <b>Dashboard</b>: a card per channel',
                'Un second panneau, en <b>Tableau de bord</b> : une carte par voie',
                'Un segundo panel, como <b>Dashboard</b>: una tarjeta por canal',
                'Un secondo pannello, come <b>Dashboard</b>: una scheda per canale',
                '第二个面板设为<b>仪表板</b>：每个通道一张卡片',
            ));
            await d.tap(split);
            await d.until(() => d.panels().length === 2, 3000);
            await d.plotType('dashboard', 1);
            await d.plot(NAMES[0], 1, { ax: 0.5, label: NAMES.join(', ') });
            if (!await d.until(() => d.panel(1).querySelectorAll('.dashboard-card').length >= NAMES.length, 6000)) {
                throw new Error('guide: the dashboard has no cards');
            }
            await d.wait(900);

            // ── Live Update ──
            const button = d.$('#live-update-file');
            await d.cam(d.$('.live-update-topbar-wrap') || button, 2.4, 700);
            d.say(say(
                '<b>Live Update</b> — in the <b>Full Desktop</b> edition',
                '<b>Live Update</b> — dans l’édition <b>Full Desktop</b>',
                '<b>Live Update</b> — en la edición <b>Full Desktop</b>',
                '<b>Live Update</b> — nell’edizione <b>Full Desktop</b>',
                '<b>实时更新</b>——<b>完整桌面版（Full Desktop）</b>的功能',
            ));
            await d.wait(900);
            const before = loaded();
            // What the logger writes two and a half seconds from now on is the event.
            line.eventAt = logger.rows() + 22;
            await d.tap(button, { after: 300 });
            if (!await d.until(() => app.files.get(fileId)?.liveUpdate?.enabled, 5000)) throw new Error('guide: Live Update did not start');
            await d.cam(null, null, 700);
            d.say(say(
                'The rows written since the file was opened arrive first',
                'Les lignes écrites depuis l’ouverture arrivent d’abord',
                'Primero llegan las filas escritas desde que se abrió',
                'Per prime arrivano le righe scritte dopo l’apertura',
                '打开文件之后写入的行先到',
            ));
            if (!await d.until(() => loaded() > before, 8000)) throw new Error('guide: Live Update read no new rows');
            await d.wait(2600);
            d.say(say(
                'Then every two seconds: the curves grow, the cards follow',
                'Puis toutes les deux secondes : les courbes s’allongent, les cartes suivent',
                'Luego cada dos segundos: las curvas crecen, las tarjetas las siguen',
                'Poi ogni due secondi: le curve crescono, le schede seguono',
                '之后每两秒一次：曲线延长，卡片随之更新',
            ));
            await d.wait(3200);
            d.say(say(
                'The pressure falls away — seen as the logger writes it',
                'La pression chute — vue au moment où l’enregistreur l’écrit',
                'La presión cae — vista mientras el registrador la escribe',
                'La pressione crolla — vista mentre il logger la scrive',
                '压力骤降——记录仪一写入就能看到',
            ));
            await d.move({ el: d.panel(1).querySelector('.dashboard-card'), ax: 0.5, ay: 0.6 });
            await d.wait(5200);
            // The event has been written: wait for the poll that brings it.
            if (!await d.until(() => loaded() >= line.eventAt + 16, 12000)) throw new Error('guide: the event did not arrive');
            await d.wait(1200);

            // ── And off ──
            await d.cam(d.$('.live-update-topbar-wrap') || button, 2.4, 700);
            d.say(say(
                'The same button pauses it: the plots keep what has arrived',
                'Le même bouton le met en pause : les graphiques gardent ce qui est arrivé',
                'El mismo botón lo pausa: los gráficos conservan lo que llegó',
                'Lo stesso pulsante lo mette in pausa: i grafici tengono ciò che è arrivato',
                '同一个按钮可暂停：图表保留已到达的数据',
            ));
            await d.tap(button, { after: 300 });
            if (!await d.until(() => !app.files.get(fileId)?.liveUpdate?.enabled, 4000)) throw new Error('guide: Live Update did not pause');
            await d.cam(null, null, 700);
            await d.park(500);
            await d.wait(1400);
            line.on = false;
        },
    },

    {
        id: 'ai-chat', g: 'ai', icon: '✦', est: 48000, ai: true, size: [1360, 790],
        t: say('Ask your data: the AI chat', 'Interroger vos données : le chat IA', 'Preguntar a los datos: el chat con IA', 'Interroga i tuoi dati: la chat IA', '向数据提问：AI 聊天'),
        d: say(
            'Write what you want to know and the assistant does it in the app: it opens plots, turns analyses on and reads their results, with the same tools you have. <b>AI → Chat here</b> works in the web and the desktop version, with your own API key — Gemini’s can be free — or with a model on your computer. In this demo the model’s words are scripted and nothing is sent; what it does in the app is real.',
            'Écrivez ce que vous voulez savoir et l’assistant le fait dans l’application : il ouvre des graphiques, active des analyses et lit leurs résultats, avec les mêmes outils que vous. <b>IA → Discuter ici</b> fonctionne dans les versions web et de bureau, avec votre propre clé d’API — celle de Gemini peut être gratuite — ou un modèle sur votre ordinateur. Dans cette démo, les mots du modèle sont écrits d’avance et rien n’est envoyé ; ce qu’il fait dans l’application est réel.',
            'Escriba lo que quiere saber y el asistente lo hace en la app: abre gráficos, activa análisis y lee sus resultados, con las mismas herramientas que usted. <b>IA → Chatear aquí</b> funciona en la versión web y en la de escritorio, con su propia clave de API — la de Gemini puede ser gratuita — o con un modelo en su computadora. En esta demo las palabras del modelo están escritas de antemano y no se envía nada; lo que hace en la app es real.',
            'Scrivi che cosa vuoi sapere e l’assistente lo fa nell’app: apre grafici, attiva analisi e ne legge i risultati, con gli stessi strumenti che hai tu. <b>IA → Conversare qui</b> funziona nella versione web e in quella desktop, con la tua chiave API — quella di Gemini può essere gratuita — o con un modello sul tuo computer. In questa demo le parole del modello sono già scritte e non viene inviato nulla; ciò che fa nell’app è reale.',
            '写下你想知道的，助手就在应用里完成：打开图表、启用分析并读取结果，用的是与你相同的工具。<b>AI → 在这里聊天</b>在网页版和桌面版都可用，使用你自己的 API 密钥（Gemini 的密钥可以免费）或本机上的模型。本演示中模型的话是预先写好的，不会发送任何内容；它在应用里做的操作是真实的。',
        ),
        async setup(d) {
            await d.loadText('motor_vibration.csv', motorCsv());
            const fileId = d.app.activeFileId;
            let plot = null;
            d.peaks = null;
            // What the model answers, request by request: three calls, then the
            // peaks the FFT found, read from its answer.
            d.aiModel([
                () => ({ call: 'get_state', ms: 1100 }),
                (answers) => {
                    plot = answerOf(answers.get_state).plots[0].id;
                    return { call: 'add_signal', args: { plot, signals: [{ file: fileId, name: 'vibration' }] } };
                },
                () => ({ call: 'set_analysis', args: { plot, analysis: 'fft', params: { windowType: 'hann' } } }),
                (answers) => {
                    d.peaks = strongestPeaks(answerOf(answers.set_analysis), 2);
                    const [a, b] = d.peaks.map((peak) => `**${Math.round(peak.frequency)} Hz**`);
                    return {
                        ms: 1300,
                        text: d.L(say(
                            'Two frequencies stand out: {a}, the strongest, and {b}, about half as high. The rest of the spectrum is noise.',
                            'Deux fréquences se détachent : {a}, la plus forte, et {b}, environ deux fois plus basse en amplitude. Le reste du spectre est du bruit.',
                            'Se destacan dos frecuencias: {a}, la más fuerte, y {b}, con cerca de la mitad de amplitud. El resto del espectro es ruido.',
                            'Spiccano due frequenze: {a}, la più forte, e {b}, con circa metà dell’ampiezza. Il resto dello spettro è rumore.',
                            '有两个频率很突出：{a} 最强，{b} 的幅值约为它的一半。频谱的其余部分是噪声。',
                        )).replace('{a}', a).replace('{b}', b),
                    };
                },
            ]);
        },
        async run(d) {
            const app = d.app;
            const chat = () => d.$('#ai-chat');
            d.say(say(
                'A noisy vibration was just opened. What is in it?',
                'Une vibration bruitée vient d’être ouverte. Que contient-elle ?',
                'Se acaba de abrir una vibración con ruido. ¿Qué hay en ella?',
                'È appena stata aperta una vibrazione rumorosa. Che cosa contiene?',
                '刚打开一条带噪声的振动信号。里面有什么？',
            ));
            await d.wait(1900);

            // ── The AI button, and its chat ──
            await d.tap('#ai-chat-btn', { after: 200 });
            const entry = () => d.$('#ai-menu [data-ai-action="chat"]');
            if (!await d.until(() => entry()?.getClientRects().length, 3000)) throw new Error('guide: no AI menu');
            await d.cam('#ai-menu', 1.35, 700);
            d.say(say(
                '<b>AI → Chat here</b>: in the web version too',
                '<b>IA → Discuter ici</b> : dans la version web aussi',
                '<b>IA → Chatear aquí</b>: también en la versión web',
                '<b>IA → Conversare qui</b>: anche nella versione web',
                '<b>AI → 在这里聊天</b>：网页版也能用',
            ));
            await d.wait(1700);
            await d.tap(entry(), { after: 0 });
            if (!await d.until(() => chat()?.querySelector('.ai-chat-setup')?.getClientRects().length, 3000)) throw new Error('guide: the chat did not open');
            await d.cam(chat(), 1.25, 800);

            // ── Once: the provider and the key ──
            d.say(say(
                'Only the first time: the provider and your API key. Gemini’s can be free',
                'La première fois seulement : le fournisseur et votre clé d’API. Celle de Gemini peut être gratuite',
                'Solo la primera vez: el proveedor y su clave de API. La de Gemini puede ser gratuita',
                'Solo la prima volta: il fornitore e la tua chiave API. Quella di Gemini può essere gratuita',
                '只需第一次设置：服务商和你的 API 密钥。Gemini 的密钥可以免费',
            ));
            await d.choose('#ai-chat-provider', 'google');
            const key = await d.reveal('#ai-chat-key');
            // (not a key: letters of the demo, shown as dots like any other)
            await d.type(key, 'demo-only-not-a-key', { enter: false, speed: 45 });
            await d.tap(await d.reveal('#ai-chat-free-tier'), { after: 500 });
            const start = await d.reveal('.ai-chat-start');
            await d.tap(start, { after: 300 });
            if (!await d.until(() => app._aiChat?.view === 'chat', 4000)) throw new Error('guide: the chat did not start');
            await d.cam(null, null, 700);
            d.say(say(
                '<b>◨</b> docks it beside the plots',
                '<b>◨</b> l’ancre à côté des graphiques',
                '<b>◨</b> lo acopla al lado de los gráficos',
                '<b>◨</b> lo aggancia accanto ai grafici',
                '<b>◨</b> 可把它停靠在图表旁边',
            ));
            await d.tap('.ai-chat-btn-dock', { after: 700 });

            // ── The question ──
            await d.cam('.ai-chat-form', 1.35, 700);
            d.say(say(
                'Ask in your own words, in your language',
                'Demandez avec vos mots, dans votre langue',
                'Pregunte con sus palabras, en su idioma',
                'Chiedi con parole tue, nella tua lingua',
                '用你自己的话、你的语言提问',
            ));
            await d.type('.ai-chat-input', d.L(say(
                'Which frequencies dominate the vibration?',
                'Quelles fréquences dominent la vibration ?',
                '¿Qué frecuencias dominan en la vibración?',
                'Quali frequenze dominano la vibrazione?',
                '振动信号里哪些频率占主导？',
            )), { speed: 45 });
            await d.cam(null, null, 700);
            d.say(say(
                'It works in the app with the tools you have: it plots the signal, turns the <b>FFT</b> on…',
                'Il travaille dans l’application avec vos outils : il trace le signal, active la <b>FFT</b>…',
                'Trabaja en la app con las mismas herramientas: grafica la señal, activa la <b>FFT</b>…',
                'Lavora nell’app con gli stessi strumenti: traccia il segnale, attiva la <b>FFT</b>…',
                '它用与你相同的工具在应用里工作：绘制信号、启用 <b>FFT</b>……',
            ));
            const spectrum = () => d.$('.fft-spectrum-pane .js-plotly-plot');
            if (!await d.until(() => d.peaks && !app._aiChat?.busy, 20000) || !spectrum()?._fullLayout) {
                throw d.modelError || new Error('guide: the assistant did not finish');
            }
            await d.wait(700);
            // The calls it made and its answer, to be read.
            const lines = d.$$('.ai-chat-log .ai-chat-msg');
            await d.cam([d.$('.ai-chat-log .ai-chat-tool'), lines[lines.length - 1]], 1.45, 800);
            d.say(say(
                '…and answers with what it measured, not with a guess',
                '…et répond avec ce qu’il a mesuré, sans deviner',
                '…y responde con lo que midió, no con una suposición',
                '…e risponde con ciò che ha misurato, senza tirare a indovinare',
                '……并用实际测得的结果回答，而不是猜测',
            ));
            await d.wait(4200);
            await d.cam(null, null, 800);
            d.say(say(
                'The two peaks are there to check, on a plot like any other',
                'Les deux pics sont là, à vérifier, sur un graphique comme les autres',
                'Los dos picos están ahí para comprobarlos, en un gráfico como cualquier otro',
                'I due picchi sono lì da verificare, su un grafico come tutti gli altri',
                '两个峰就在那里，可在普通图表上自行核对',
            ));
            for (const peak of d.peaks) {
                await d.move(plotPoint(spectrum(), peak.frequency, peak.amplitude * 0.9));
                await d.wait(1200);
            }
            await d.park(500);
            await d.wait(700);
        },
    },

    {
        id: 'ai-connect', g: 'ai', icon: '🔌', est: 60000, ai: true, size: [1540, 860], beside: 420,
        t: say('Claude drives the app', 'Claude pilote l’application', 'Claude maneja la app', 'Claude guida l’app', '让 Claude 操作应用'),
        d: say(
            'In the <b>Full Desktop</b> edition, the AI app you already have — Claude Desktop here; Claude Code, Codex and others too — can work in Time Series Explorer, with your subscription and no API key. Your files stay on your computer: the AI gets names and results, as much as you allow, and the app asks before anything is removed. Here Claude’s window is a drawing and its words are scripted; the connection dialog and what happens in the app are real.',
            'Dans l’édition <b>Full Desktop</b>, l’application d’IA que vous avez déjà — ici Claude Desktop ; Claude Code, Codex et d’autres aussi — peut travailler dans Time Series Explorer, avec votre abonnement et sans clé d’API. Vos fichiers restent sur votre ordinateur : l’IA reçoit des noms et des résultats, autant que vous l’autorisez, et l’application demande avant toute suppression. Ici la fenêtre de Claude est un dessin et ses mots sont écrits d’avance ; la fenêtre de connexion et ce qui se passe dans l’application sont réels.',
            'En la edición <b>Full Desktop</b>, la app de IA que ya tiene — aquí Claude Desktop; también Claude Code, Codex y otras — puede trabajar en Time Series Explorer, con su suscripción y sin clave de API. Sus archivos quedan en su computadora: la IA recibe nombres y resultados, hasta donde usted lo permita, y la app pregunta antes de quitar algo. Aquí la ventana de Claude es un dibujo y sus palabras están escritas de antemano; el diálogo de conexión y lo que pasa en la app son reales.',
            'Nell’edizione <b>Full Desktop</b>, l’app di IA che hai già — qui Claude Desktop; anche Claude Code, Codex e altre — può lavorare in Time Series Explorer, con il tuo abbonamento e senza chiave API. I tuoi file restano sul tuo computer: l’IA riceve nomi e risultati, per quanto le consenti, e l’app chiede prima di rimuovere qualcosa. Qui la finestra di Claude è un disegno e le sue parole sono già scritte; la finestra di connessione e ciò che accade nell’app sono reali.',
            '在<b>完整桌面版（Full Desktop）</b>中，你已有的 AI 应用（这里是 Claude Desktop，也可以是 Claude Code、Codex 等）可以在 Time Series Explorer 里工作，使用你的订阅，无需 API 密钥。文件留在你的电脑上：AI 只按你允许的程度获得名称和结果，移除任何内容前应用都会询问。这里 Claude 的窗口是画出来的，它的话是预先写好的；连接对话框和应用里发生的一切都是真实的。',
        ),
        async setup(d) {
            // Claude's window and the desktop edition's side of the connection
            // (guide-ai-client.js): a stand-in beside the app's window.
            d.aiClient({
                id: 'claude-desktop', client: 'Claude',
                title: d.L(say('Claude Desktop — simulated', 'Claude Desktop — simulé', 'Claude Desktop — simulado', 'Claude Desktop — simulato', 'Claude Desktop——模拟')),
                hello: d.L(say('How can I help?', 'Comment puis-je aider ?', '¿En qué puedo ayudar?', 'Come posso aiutare?', '有什么可以帮忙的？')),
                placeholder: d.L(say('Write a message…', 'Écrire un message…', 'Escriba un mensaje…', 'Scrivi un messaggio…', '输入消息……')),
                allow: d.L(say('Allow', 'Autoriser', 'Permitir', 'Consenti', '允许')),
                deny: d.L(say('Deny', 'Refuser', 'Rechazar', 'Rifiuta', '拒绝')),
            });
            await d.loadText('building_2025.csv', buildingCsv());
            const pm = d.app.plotManager;
            pm._handleVariableDrop(d.panel(0).dataset.id, ['load_kW'], d.panel(0), { axis: 'y' });
            await d.until(() => d.panel(0).querySelector('.js-plotly-plot')?._fullLayout, 6000);
            await d.wait(300);
            d.app.layoutManager.splitPanel(d.panel(0).dataset.id, 'h');
            await d.until(() => d.panels().length === 2, 3000);
            pm._handleVariableDrop(d.panel(1).dataset.id, ['pv_kW'], d.panel(1), { axis: 'y' });
            await d.until(() => d.panels().every((panel) => panel.querySelector('.js-plotly-plot')?._fullLayout), 8000);
        },
        async run(d) {
            const claude = d.aiClient();
            d.say(say(
                'Two programs on one computer: the app and <b>Claude</b>. Let’s connect them',
                'Deux programmes sur un ordinateur : l’application et <b>Claude</b>. Connectons-les',
                'Dos programas en una computadora: la app y <b>Claude</b>. Vamos a conectarlos',
                'Due programmi su un computer: l’app e <b>Claude</b>. Colleghiamoli',
                '同一台电脑上的两个程序：本应用和 <b>Claude</b>。把它们连接起来',
            ));
            await d.wait(2400);

            // ── In the app: AI → Connect your AI app ──
            await d.tap('#ai-chat-btn', { after: 200 });
            const entry = () => d.$('#ai-menu [data-ai-action="connect"]');
            if (!await d.until(() => entry()?.getClientRects().length, 3000)) throw new Error('guide: no AI menu');
            await d.cam('#ai-menu', 1.35, 700);
            d.say(say(
                '<b>AI → Connect your AI app</b>, in the <b>Full Desktop</b> edition',
                '<b>IA → Connecter votre application d’IA</b>, dans l’édition <b>Full Desktop</b>',
                '<b>IA → Conectar tu app de IA</b>, en la edición <b>Full Desktop</b>',
                '<b>IA → Collegare la tua app di IA</b>, nell’edizione <b>Full Desktop</b>',
                '<b>AI → 连接你的 AI 应用</b>，在<b>完整桌面版（Full Desktop）</b>中',
            ));
            await d.wait(1600);
            await d.tap(entry(), { after: 0 });
            await d.cam(null, null, 0);
            const dialog = () => d.$('.ai-settings-dialog');
            if (!await d.until(() => dialog()?.getClientRects().length, 3000)) throw new Error('guide: the connection dialog did not open');
            await d.wait(350);
            await d.cam(dialog(), 1.15, 800);
            d.say(say(
                'Turn it on: only programs on this computer can reach the app',
                'Activez : seuls les programmes de cet ordinateur peuvent joindre l’application',
                'Se enciende: solo los programas de esta computadora pueden llegar a la app',
                'Attiva: solo i programmi di questo computer possono raggiungere l’app',
                '打开开关：只有本机的程序能访问应用',
            ));
            await d.tap('#ai-enable', { after: 900 });
            const picker = () => d.$('#ai-client');
            if (!await d.until(() => picker()?.getClientRects().length, 3000)) throw new Error('guide: the connection did not turn on');
            await d.cam(dialog(), 1.15, 500);
            d.say(say(
                'Choose <b>Claude Desktop</b>, then <b>Connect</b>',
                'Choisissez <b>Claude Desktop</b>, puis <b>Connecter</b>',
                'Se elige <b>Claude Desktop</b> y luego <b>Conectar</b>',
                'Scegli <b>Claude Desktop</b>, poi <b>Collega</b>',
                '选择 <b>Claude Desktop</b>，然后点<b>连接</b>',
            ));
            await d.choose(picker(), 'claude-desktop');
            await d.tap(await d.reveal('#ai-connect'), { after: 300 });
            if (!await d.until(() => claude.state.connected && d.$('#ai-connect-state.connected'), 6000)) throw new Error('guide: Claude was not connected');
            await d.wait(1500);
            await d.tap(await d.reveal('.ai-settings-foot .modal-btn-confirm, .ai-settings-dialog .modal-buttons .modal-btn-confirm'), { after: 500 });

            // ── Claude reads its settings when it starts ──
            await d.cam(null, null, 700);
            d.say(say(
                'Quit Claude completely and open it again: it looks for the app when it starts',
                'Quittez complètement Claude et rouvrez-le : il cherche l’application au démarrage',
                'Se cierra Claude por completo y se vuelve a abrir: busca la app al arrancar',
                'Chiudi del tutto Claude e riaprilo: cerca l’app all’avvio',
                '完全退出 Claude 再重新打开：它在启动时查找应用',
            ));
            await d.tap(claude.el.close, { after: 100 });
            await claude.quit();
            await d.wait(700);
            await d.tap(claude.el.icon, { after: 100 });
            await claude.start();
            await d.move(claude.el.chip);
            await d.wait(1500);

            // ── The request ──
            await d.cam(claude.el.box, 1.3, 700);
            d.say(say(
                'Now ask Claude, in your own words',
                'Demandez maintenant à Claude, avec vos mots',
                'Ahora, pídale algo a Claude con sus palabras',
                'Ora chiedi a Claude, con parole tue',
                '现在用你自己的话向 Claude 提问',
            ));
            await d.tap(claude.el.input, { after: 200 });
            await claude.type(d.L(say(
                'In Time Series Explorer, how does the building’s load differ between workdays and weekends?',
                'Dans Time Series Explorer, en quoi la charge du bâtiment diffère-t-elle entre jours ouvrés et week-ends ?',
                'En Time Series Explorer, ¿en qué se diferencia el consumo del edificio entre días laborables y fines de semana?',
                'In Time Series Explorer, come cambia il carico dell’edificio tra giorni feriali e fine settimana?',
                '在 Time Series Explorer 里，这栋楼的负荷在工作日和周末有什么不同？',
            )));
            await d.tap(claude.el.send, { after: 100 });
            claude.send();
            await d.cam(null, null, 700);
            const question = claude.ask(d.L(say(
                'Use <b>time-series-explorer</b>?',
                'Utiliser <b>time-series-explorer</b> ?',
                '¿Usar <b>time-series-explorer</b>?',
                'Usare <b>time-series-explorer</b>?',
                '使用 <b>time-series-explorer</b>？',
            )));
            d.say(say(
                'Claude asks before it uses the app',
                'Claude demande avant d’utiliser l’application',
                'Claude pregunta antes de usar la app',
                'Claude chiede prima di usare l’app',
                'Claude 在使用应用之前会先询问',
            ));
            await d.wait(1300);
            await d.tap(question.yes, { after: 200 });
            question.done();
            d.say(say(
                'It works in your window, on your file: you see every step',
                'Il travaille dans votre fenêtre, sur votre fichier : vous voyez chaque étape',
                'Trabaja en su ventana, con su archivo: se ve cada paso',
                'Lavora nella tua finestra, sul tuo file: vedi ogni passo',
                '它在你的窗口里、用你的文件工作：每一步都看得见',
            ));
            const plots = answerOf(await claude.call('get_state')).plots.map((plot) => plot.id);
            const profile = answerOf(await claude.call('set_analysis', {
                plot: plots[0], analysis: 'temporal-profile',
                params: { period: 'day', resolutionMinutes: 60, renderMode: 'line', dayGrouping: 'day-type', combineWeekends: true, workdays: true, weekends: true },
            }));
            const [work, rest] = ['workday', 'weekend'].map((category) => highestBin(profile, category));
            await d.wait(900);
            await d.cam(d.panel(0), 1.05, 800);
            await d.wait(1800);
            await d.cam([claude.el.log.lastElementChild, claude.el.box], 1.4, 800);
            d.say(say(
                'The answer comes from the app’s own result',
                'La réponse vient du résultat calculé par l’application',
                'La respuesta sale del resultado que calculó la app',
                'La risposta viene dal risultato calcolato dall’app',
                '答案来自应用自己算出的结果',
            ));
            await claude.answer(d.L(say(
                'On workdays the load peaks at <b>{wt}</b>, at about <b>{wv} kW</b>. On weekends it is flatter and peaks earlier, at <b>{rt}</b>, at about <b>{rv} kW</b>.',
                'Les jours ouvrés, la charge culmine à <b>{wt}</b>, à environ <b>{wv} kW</b>. Le week-end elle est plus plate et culmine plus tôt, à <b>{rt}</b>, à environ <b>{rv} kW</b>.',
                'Los días laborables el consumo llega a su máximo a las <b>{wt}</b>, con unos <b>{wv} kW</b>. Los fines de semana es más plano y el máximo es más temprano, a las <b>{rt}</b>, con unos <b>{rv} kW</b>.',
                'Nei giorni feriali il carico tocca il massimo alle <b>{wt}</b>, con circa <b>{wv} kW</b>. Nel fine settimana è più piatto e il massimo arriva prima, alle <b>{rt}</b>, con circa <b>{rv} kW</b>.',
                '工作日的负荷在 <b>{wt}</b> 达到峰值，约 <b>{wv} kW</b>。周末更平缓，峰值更早，在 <b>{rt}</b>，约 <b>{rv} kW</b>。',
            )).replace('{wt}', work.bin).replace('{wv}', String(Math.round(work.mean))).replace('{rt}', rest.bin).replace('{rv}', String(Math.round(rest.mean))));
            await d.wait(2200);

            // ── Something removed: the app asks ──
            d.say(say(
                'And if you ask it to remove something…',
                'Et si vous lui demandez de supprimer quelque chose…',
                'Y si se le pide quitar algo…',
                'E se gli chiedi di rimuovere qualcosa…',
                '如果让它移除某些内容……',
            ));
            await d.tap(claude.el.input, { after: 150 });
            await claude.type(d.L(say(
                'Close the solar plot',
                'Ferme le graphique du solaire',
                'Cierra el gráfico de la energía solar',
                'Chiudi il grafico del solare',
                '关闭光伏那张图',
            )));
            await d.tap(claude.el.send, { after: 100 });
            claude.send();
            await d.cam(null, null, 700);
            const removal = claude.call('remove_plot', { plot: plots[1] });
            // (told of a failure below, where the answer is awaited)
            removal.catch(() => {});
            const asked = () => d.$('.modal-dialog-ai .modal-btn-confirm');
            if (!await d.until(() => asked()?.getClientRects().length, 5000)) throw new Error('guide: the app did not ask');
            d.say(say(
                '…the app asks you first: you have the last word',
                '…l’application vous demande d’abord : vous avez le dernier mot',
                '…la app pregunta primero: usted tiene la última palabra',
                '…l’app chiede prima a te: l’ultima parola è tua',
                '……应用会先问你：最后由你决定',
            ));
            await d.wait(300);
            await d.cam('.modal-dialog-ai', 1.2, 700);
            await d.wait(2000);
            await d.tap(asked(), { after: 300 });
            if ((await removal)?.ok === false || !await d.until(() => d.panels().length === 1, 3000)) throw new Error('guide: the plot was not closed');
            await d.cam(null, null, 700);
            await claude.answer(d.L(say(
                'Done: only the daily profile is left.',
                'C’est fait : il ne reste que le profil journalier.',
                'Listo: solo queda el perfil diario.',
                'Fatto: resta solo il profilo giornaliero.',
                '完成：只剩下日变化曲线。',
            )));
            d.say(say(
                'Your data and your plots, with the AI you already use',
                'Vos données et vos graphiques, avec l’IA que vous utilisez déjà',
                'Sus datos y sus gráficos, con la IA que ya usa',
                'I tuoi dati e i tuoi grafici, con l’IA che usi già',
                '你的数据和图表，配上你已在使用的 AI',
            ));
            await d.park(500);
            await d.wait(1500);
        },
    },

    {
        id: 'python-filter', g: 'python', icon: 'π', est: 70000,
        t: say('The same filter in Python', 'Le même filtre en Python', 'El mismo filtro en Python', 'Lo stesso filtro in Python', '用 Python 做同一个滤波'),
        d: say(
            'Filter a signal with the <b>Filter</b> of the data tools, then do it again in the <b>Python</b> panel with scipy — Butterworth, order 4, the same start — and compare: the two results are the same numbers, to rounding. <b>Signals…</b> hands the file’s signals to Python; a variable of Python is dragged onto a plot like any signal. Python runs in the browser: nothing to install.',
            'Filtrez un signal avec le <b>Filtre</b> des outils de données, puis refaites-le dans le panneau <b>Python</b> avec scipy — Butterworth, ordre 4, le même départ — et comparez : les deux résultats sont les mêmes nombres, à l’arrondi près. <b>Signaux…</b> passe les signaux du fichier à Python ; une variable de Python se glisse sur un graphique comme n’importe quel signal. Python tourne dans le navigateur : rien à installer.',
            'Filtre una señal con el <b>Filtro</b> de las herramientas de datos, hágalo de nuevo en el panel <b>Python</b> con scipy — Butterworth, orden 4, el mismo arranque — y compare: los dos resultados son los mismos números, salvo el redondeo. <b>Señales…</b> pasa las señales del archivo a Python; una variable de Python se arrastra a un gráfico como cualquier señal. Python corre en el navegador: nada que instalar.',
            'Filtra un segnale con il <b>Filtro</b> degli strumenti dati, poi rifallo nel pannello <b>Python</b> con scipy — Butterworth, ordine 4, la stessa partenza — e confronta: i due risultati sono gli stessi numeri, a meno dell’arrotondamento. <b>Segnali…</b> passa i segnali del file a Python; una variabile di Python si trascina su un grafico come qualsiasi segnale. Python gira nel browser: niente da installare.',
            '先用数据工具的<b>滤波器</b>对信号滤波，再在 <b>Python</b> 面板里用 scipy 做一遍——Butterworth、4 阶、相同的起始状态——然后比较：两个结果是同一组数字，只差舍入误差。<b>信号…</b>把文件里的信号交给 Python；Python 的变量可以像任何信号一样拖到图上。Python 在浏览器里运行：无需安装。',
        ),
        async setup(d) {
            await d.loadText('shaft_speed.csv', shaftSpeedCsv({ spikes: false }));
            d.app.plotManager._handleVariableDrop(d.panel(0).dataset.id, ['speed'], d.panel(0), { axis: 'y' });
            await d.until(() => d.$('.layout-panel .js-plotly-plot')?._fullLayout, 6000);
        },
        async run(d) {
            const app = d.app;
            const engine = () => app._pythonEngine?.();
            // Python is idle: nothing running, loading or being drawn.
            const idle = () => engine()?.state === 'ready' && !app._pythonPanel?.load && !app._pythonPanel?.plotting && !app._pythonPanel?.reloading;
            const gd = () => d.$('.layout-panel .js-plotly-plot');
            const traces = () => gd()?.data?.length || 0;

            d.say(say(
                'A noisy speed: filter it with the app, then with Python',
                'Une vitesse bruitée : filtrons-la avec l’application, puis avec Python',
                'Una velocidad con ruido: la filtramos con la app, y después con Python',
                'Una velocità rumorosa: filtriamola con l’app, poi con Python',
                '一条带噪声的转速：先用应用滤波，再用 Python',
            ));
            await d.wait(2000);

            // ── The app's filter ──
            const tools = d.$('.data-tools-section');
            const source = d.$('#outlier-variable');
            await d.reveal(tools);
            await d.cam(tools, 1.5, 700);
            d.say(say(
                '<b>Data tools</b> → <b>Filter</b> on <b>speed</b>',
                '<b>Outils de données</b> → <b>Filtre</b> sur <b>speed</b>',
                '<b>Herramientas de datos</b> → <b>Filtro</b> sobre <b>speed</b>',
                '<b>Strumenti dati</b> → <b>Filtro</b> su <b>speed</b>',
                '<b>数据工具</b> → 对 <b>speed</b> 用<b>滤波器</b>',
            ));
            await d.tap('.data-tool-tile[data-tool="filter"]', { after: 200 });
            if (!await d.until(() => d.$('#data-tool-select').value === 'filter' && source.getClientRects().length, 4000)) throw new Error('guide: the filter did not open');
            await d.reveal(source);
            await d.choose(source, 'speed', { after: 300 });
            const cutoff = d.$('#filter-design-cutoff');
            await d.reveal(cutoff);
            await d.cam(tools, 1.5, 500);
            d.say(say(
                'Butterworth low-pass, order 4, cut-off <b>1 Hz</b>',
                'Passe-bas de Butterworth, ordre 4, coupure à <b>1 Hz</b>',
                'Pasa bajos Butterworth, orden 4, corte en <b>1 Hz</b>',
                'Passa-basso di Butterworth, ordine 4, taglio a <b>1 Hz</b>',
                'Butterworth 低通，4 阶，截止频率 <b>1 Hz</b>',
            ));
            await d.type(cutoff, '1');
            await d.wait(900);
            const createAndPlot = d.$('#data-tool-create-plot');
            await d.reveal(createAndPlot);
            // (one row per signal made, in the list under the tools; the plot
            // already counts the preview among its curves)
            const made = () => d.$$('#data-tool-table .data-tool-row').length;
            const before = made();
            await d.tap(createAndPlot, { after: 200 });
            if (!await d.until(() => d.$('#data-tool-select').value === '' && made() > before, 8000)) throw new Error('guide: the filter did not create its signal');
            await d.cam(null, null, 800);
            d.say(say(
                '<b>speed filtered</b>: made by the app',
                '<b>speed filtered</b> : calculé par l’application',
                '<b>speed filtered</b>: hecha por la app',
                '<b>speed filtered</b>: calcolato dall’app',
                '<b>speed filtered</b>：由应用计算',
            ));
            await d.park(500);
            await d.wait(1600);

            // ── Python ──
            d.say(say(
                'The <b>Python</b> button of the top bar opens the panel',
                'Le bouton <b>Python</b> de la barre du haut ouvre le panneau',
                'El botón <b>Python</b> de la barra superior abre el panel',
                'Il pulsante <b>Python</b> della barra in alto apre il pannello',
                '顶栏的 <b>Python</b> 按钮打开面板',
            ));
            await d.tap('#python-btn', { after: 300 });
            if (!await d.until(() => d.$('#python-dock:not([hidden])'), 4000)) throw new Error('guide: the Python panel did not open');
            const dock = d.$('#python-dock');
            await d.cam(dock, 1.2, 700);
            d.say(say(
                'Python starts in the browser — nothing to install',
                'Python démarre dans le navigateur — rien à installer',
                'Python arranca en el navegador — nada que instalar',
                'Python parte nel browser — niente da installare',
                'Python 在浏览器里启动——无需安装',
            ));
            if (!await d.until(idle, 120000)) throw new Error('guide: Python did not start');
            await d.wait(600);

            d.say(say(
                '<b>Signals…</b>: the file’s signals into Python, as <b>sig</b>, <b>t</b> and <b>fs</b>',
                '<b>Signaux…</b> : les signaux du fichier dans Python, en <b>sig</b>, <b>t</b> et <b>fs</b>',
                '<b>Señales…</b>: las señales del archivo a Python, como <b>sig</b>, <b>t</b> y <b>fs</b>',
                '<b>Segnali…</b>: i segnali del file in Python, come <b>sig</b>, <b>t</b> e <b>fs</b>',
                '<b>信号…</b>：把文件里的信号交给 Python，即 <b>sig</b>、<b>t</b> 和 <b>fs</b>',
            ));
            await d.tap('.python-btn-load', { after: 300 });
            if (!await d.until(() => d.$('.modal-dialog-python-load .python-load-confirm'), 4000)) throw new Error('guide: no Signals dialog');
            await d.cam(d.$('.modal-dialog-python-load'), 1.3, 600);
            await d.wait(900);
            await d.tap('.python-load-confirm', { after: 300 });
            if (!await d.until(() => !d.$('.modal-dialog-python-load') && idle()
                && d.$('.python-vars-table tbody tr[data-name="sig"]'), 30000)) throw new Error('guide: the signals were not loaded');
            await d.cam(dock, 1.2, 600);
            await d.wait(800);

            d.say(say(
                'The same filter with <b>scipy.signal</b>: the same design, the same start',
                'Le même filtre avec <b>scipy.signal</b> : la même conception, le même départ',
                'El mismo filtro con <b>scipy.signal</b>: el mismo diseño, el mismo arranque',
                'Lo stesso filtro con <b>scipy.signal</b>: lo stesso progetto, la stessa partenza',
                '用 <b>scipy.signal</b> 做同一个滤波：同样的设计，同样的起始状态',
            ));
            await d.type('.python-code', PYTHON_FILTER_SCRIPT, { enter: false, speed: 28 });
            await d.wait(500);
            await d.tap('.python-btn-run', { after: 200 });
            const out = () => d.$('.python-console-out')?.innerText || '';
            if (!await d.until(() => /max \|y - app\| = /.test(out()) && idle(), 120000)) {
                throw new Error(`guide: the script did not print its comparison (${out().slice(-300)})`);
            }
            const found = out().match(/max \|y - app\| = (\S+)/);
            const difference = found ? Number(found[1]) : NaN;
            // What the caption says: under 10⁻¹², on values of about 10.
            if (!(difference < 1e-12)) throw new Error(`guide: Python and the app differ by ${found?.[1]}`);
            d.say(say(
                'At most 10⁻¹² apart, on values of about 10: rounding — the same numbers',
                'Au plus 10⁻¹² d’écart, sur des valeurs d’environ 10 : l’arrondi — les mêmes nombres',
                'Como mucho 10⁻¹² de diferencia, sobre valores de alrededor de 10: redondeo — los mismos números',
                'Al massimo 10⁻¹² di scarto, su valori di circa 10: arrotondamento — gli stessi numeri',
                '在约为 10 的数值上，差异至多 10⁻¹²：只是舍入——同一组数字',
            ));
            await d.wait(2600);

            // ── Python's result on the plot ──
            const row = d.$('.python-vars-table tbody tr[data-name="y"]:not([data-column])');
            if (!row) throw new Error('guide: no y in the list of variables');
            d.say(say(
                'Drag <b>y</b> from Python’s variables onto the plot',
                'Glissez <b>y</b> des variables de Python sur le graphique',
                'Arrastre <b>y</b> de las variables de Python al gráfico',
                'Trascina <b>y</b> dalle variabili di Python sul grafico',
                '把 Python 变量里的 <b>y</b> 拖到图上',
            ));
            await d.cam(null, null, 600);
            const shown = traces();
            await d.dragDrop(row, plotArea(gd(), 0.55, 0.45), { label: 'y' });
            if (!await d.until(() => d.$('.modal-dialog-python-axis .python-axis-confirm'), 6000)) throw new Error('guide: no X axis question');
            d.say(say(
                'Over <b>t</b>, the time Python was given',
                'Sur <b>t</b>, le temps donné à Python',
                'Sobre <b>t</b>, el tiempo que recibió Python',
                'Su <b>t</b>, il tempo dato a Python',
                '以 <b>t</b>（交给 Python 的时间）为横轴',
            ));
            await d.wait(1200);
            await d.tap('.python-axis-confirm', { after: 300 });
            if (!await d.until(() => !d.$('.modal-dialog-python-axis') && idle() && traces() > shown, 20000)) throw new Error('guide: y was not drawn');
            await d.cam(gd(), 1.15, 800);
            d.say(say(
                '<b>y</b> lies on <b>speed filtered</b>: one curve on the other',
                '<b>y</b> recouvre <b>speed filtered</b> : une courbe sur l’autre',
                '<b>y</b> cae sobre <b>speed filtered</b>: una curva sobre la otra',
                '<b>y</b> si sovrappone a <b>speed filtered</b>: una curva sull’altra',
                '<b>y</b> 与 <b>speed filtered</b> 完全重合：一条压在另一条上',
            ));
            await d.park(500);
            await d.wait(3000);
        },
    },

    {
        id: 'phone', g: 'phone', icon: '▯', est: 42000, device: 'phone',
        t: say('The same app, on a phone', 'La même application, sur un téléphone', 'La misma app, en un teléfono', 'La stessa app, su un telefono', '同一个应用，在手机上'),
        d: say(
            'Open the same address on a phone or a tablet: nothing to install, and the same files, plots and analyses, laid out for a finger. Tap signals to plot them, pan with one finger, pinch with two, double tap to fit; <b>Analyze</b> holds every analysis, <b>Plot</b> the statistics and the export to the phone’s share menu. What a phone does not have: Live Update, which belongs to the Full Desktop edition, and this animated guide.',
            'Ouvrez la même adresse sur un téléphone ou une tablette : rien à installer, et les mêmes fichiers, graphiques et analyses, disposés pour le doigt. Touchez les signaux pour les tracer, déplacez avec un doigt, pincez avec deux, touchez deux fois pour tout ajuster ; <b>Analyser</b> contient toutes les analyses, <b>Graphique</b> les statistiques et l’export vers le menu de partage du téléphone. Ce qu’un téléphone n’a pas : Live Update, propre à l’édition Full Desktop, et ce guide animé.',
            'Abra la misma dirección en un teléfono o una tableta: nada que instalar, y los mismos archivos, gráficos y análisis, dispuestos para el dedo. Toque las señales para graficarlas, desplace con un dedo, pellizque con dos, toque dos veces para ajustar; <b>Analizar</b> reúne todos los análisis, <b>Gráfico</b> las estadísticas y la exportación al menú de compartir del teléfono. Lo que un teléfono no tiene: Live Update, propio de la edición Full Desktop, y esta guía animada.',
            'Apri lo stesso indirizzo su un telefono o un tablet: niente da installare, e gli stessi file, grafici e analisi, disposti per il dito. Tocca i segnali per tracciarli, sposta con un dito, pizzica con due, tocca due volte per adattare; <b>Analizza</b> contiene tutte le analisi, <b>Grafico</b> le statistiche e l’esportazione verso il menu di condivisione del telefono. Ciò che un telefono non ha: Live Update, proprio dell’edizione Full Desktop, e questa guida animata.',
            '在手机或平板上打开同一个网址：无需安装，同样的文件、图表和分析，按手指操作重新排布。点一下信号即可绘图，单指平移，双指捏合缩放，双击自适应；<b>分析</b>里有全部分析，<b>图表</b>里有统计和导出（可送到手机的分享菜单）。手机上没有的：实时更新（属于完整桌面版 Full Desktop），以及这份动画指南。',
        ),
        async setup(d) {
            await d.loadText('pump_bearing.csv', pumpBearingCsv());
            if (!d.app._compactIsActive()) throw new Error('guide: the frame is not in the phone layout');
        },
        async run(d) {
            const app = d.app;
            const plot = () => app.plotManager.plots.get(app._compactActivePanelId());
            const gd = () => plot()?.div;
            const span = () => {
                const [lo, hi] = gd()._fullLayout.xaxis.range.map(Number);
                return { lo, hi, width: hi - lo };
            };
            // A sheet slides, and the plot is drawn again once it has settled.
            const settled = async (sheet) => {
                const ok = await d.until(() => app._compact.sheet === sheet && gd()?._fullLayout, 5000);
                if (!ok) throw new Error(`guide: the phone layout did not ${sheet ? `open ${sheet}` : 'close its sheet'}`);
                await d.wait(500);
            };

            d.say(say(
                'On site, a logger file opened on the phone',
                'Sur site, un fichier d’enregistreur ouvert sur le téléphone',
                'En campo, un archivo de registrador abierto en el teléfono',
                'Sul campo, un file del logger aperto sul telefono',
                '在现场，用手机打开一份记录仪文件',
            ));
            await d.wait(2000);

            // ── Tap to plot ──
            d.say(say(
                'Tap <b>Choose signals</b>…',
                'Touchez <b>Choisir des signaux</b>…',
                'Toque <b>Elegir señales</b>…',
                'Tocca <b>Scegli i segnali</b>…',
                '点<b>选择信号</b>……',
            ));
            await d.tap('.compact-active-panel .compact-placeholder-btn', { after: 200 });
            if (!await d.until(() => app._compact.sheet === 'data' && d.$('.compact-sheet #variables-tree .tree-item'), 5000)) {
                throw new Error('guide: the Data sheet did not open');
            }
            await d.wait(600);
            d.say(say(
                '…and tap a signal to plot it: two vibrations of a pump bearing',
                '…et touchez un signal pour le tracer : deux vibrations d’un palier de pompe',
                '…y toque una señal para graficarla: dos vibraciones de un cojinete de bomba',
                '…e tocca un segnale per tracciarlo: due vibrazioni di un cuscinetto di pompa',
                '……再点信号即可绘图：水泵轴承的两路振动',
            ));
            for (const [n, name] of ['vib_x', 'vib_y'].entries()) {
                const row = await d.variable(name);
                await d.tap({ el: row.querySelector('.tree-label') || row }, { after: 200 });
                if (!await d.until(() => plot()?.traces.length === n + 1, 5000)) throw new Error(`guide: ${name} was not plotted`);
                await d.wait(500);
            }
            d.say(say(
                '<b>Done</b>: the plot takes the whole screen',
                '<b>Terminé</b> : le graphique prend tout l’écran',
                '<b>Listo</b>: el gráfico ocupa toda la pantalla',
                '<b>Fatto</b>: il grafico prende tutto lo schermo',
                '<b>完成</b>：图表占满整个屏幕',
            ));
            await d.tap('.compact-sheet .compact-data-done', { after: 200 });
            await settled(null);
            await d.wait(1200);
            const full = span();

            // ── Fingers on the plot ──
            d.say(say(
                'Two fingers: pinch out to zoom on the time axis',
                'Deux doigts : écartez pour zoomer sur l’axe du temps',
                'Dos dedos: sepárelos para ampliar el eje de tiempo',
                'Due dita: allargale per ingrandire l’asse del tempo',
                '双指：张开即可放大时间轴',
            ));
            await d.pinch(plotArea(gd(), 0.5, 0.45), 60, 250, { ms: 1200 });
            await d.pinch(plotArea(gd(), 0.5, 0.6), 60, 250, { ms: 1200 });
            if (!await d.until(() => span().width < full.width / 4, 4000)) throw new Error('guide: the pinch did not zoom the plot');
            await d.wait(900);
            d.say(say(
                'One finger: drag to move along the record',
                'Un doigt : glissez pour parcourir l’enregistrement',
                'Un dedo: arrastre para recorrer el registro',
                'Un dito: trascina per scorrere la registrazione',
                '单指：拖动即可沿记录平移',
            ));
            const before = span();
            await d.drag(plotArea(gd(), 0.78, 0.5), plotArea(gd(), 0.2, 0.5), { ms: 1300 });
            if (!await d.until(() => span().lo > before.lo + before.width / 4, 4000)) throw new Error('guide: the finger did not pan the plot');
            await d.wait(900);
            d.say(say(
                'Double tap: the whole record again',
                'Touchez deux fois : tout l’enregistrement à nouveau',
                'Toque dos veces: todo el registro de nuevo',
                'Tocca due volte: di nuovo tutta la registrazione',
                '双击：回到整段记录',
            ));
            const fitted = () => span().width > full.width * 0.95;
            await d.doubleTap(plotArea(gd(), 0.5, 0.5));
            // (two taps that a busy machine spread too far apart are not a
            // double tap: the plot's own Fit button does what was meant)
            if (!await d.until(fitted, 2500)) {
                await d.wait(4200);
                await d.tap('.compact-active-panel .compact-fit-btn[data-axis="all"]');
            }
            if (!await d.until(fitted, 4000)) throw new Error('guide: the plot did not fit');
            await d.wait(1200);

            // ── An analysis ──
            d.say(say(
                '<b>Analyze</b> → Fourier (FFT)',
                '<b>Analyser</b> → Fourier (FFT)',
                '<b>Analizar</b> → Fourier (FFT)',
                '<b>Analizza</b> → Fourier (FFT)',
                '<b>分析</b> → Fourier (FFT)',
            ));
            await d.tap('.compact-nav-btn[data-sheet="analyze"]', { after: 200 });
            await settled('analyze');
            // (the list of analyses: None first, then Fourier)
            await d.tap(d.$$('.compact-sheet .compact-radio')[1], { after: 200 });
            const spectrum = () => d.$('.compact-active-panel .fft-spectrum-pane .js-plotly-plot');
            if (!await d.until(() => plot()?.mode === 'fft' && spectrum()?._fullLayout && /ready/.test(d.$('.compact-active-panel .fft-status')?.className || ''), 10000)) {
                throw new Error('guide: no spectrum on the phone');
            }
            await d.wait(900);
            await d.tap('.compact-sheet .compact-sheet-close', { after: 200 });
            await settled(null);
            d.say(say(
                'The signal above, its spectrum below — tap a peak to read it',
                'Le signal en haut, son spectre en bas — touchez un pic pour le lire',
                'Arriba la señal, abajo su espectro — toque un pico para leerlo',
                'Sopra il segnale, sotto il suo spettro — tocca un picco per leggerlo',
                '上方是信号，下方是频谱——点一下峰值即可读数',
            ));
            await d.wait(1000);
            await d.tap(plotPoint(spectrum(), 12.5, 1), { after: 400 });
            d.say(say(
                '<b>12.5 Hz</b>: the running speed, 750 rpm — and its harmonic',
                '<b>12,5 Hz</b> : la vitesse de rotation, 750 tr/min — et son harmonique',
                '<b>12,5 Hz</b>: la velocidad de giro, 750 rpm — y su armónico',
                '<b>12,5 Hz</b>: la velocità di rotazione, 750 giri/min — e la sua armonica',
                '<b>12.5 Hz</b>：转速 750 转/分——以及它的谐波',
            ));
            await d.wait(2600);

            // ── Statistics and export ──
            d.say(say(
                '<b>Plot</b>: the plot’s type and signals, statistics, export',
                '<b>Graphique</b> : type et signaux du graphique, statistiques, export',
                '<b>Gráfico</b>: tipo y señales del gráfico, estadísticas, exportación',
                '<b>Grafico</b>: tipo e segnali del grafico, statistiche, esportazione',
                '<b>图表</b>：图表类型与信号、统计、导出',
            ));
            await d.tap('.compact-nav-btn[data-sheet="plot"]', { after: 200 });
            await settled('plot');
            const exportButton = d.$('.compact-sheet .compact-export-btn');
            if (!exportButton) throw new Error('guide: the Plot sheet has no Export');
            await d.reveal(exportButton, 900);
            await d.wait(1400);
            d.say(say(
                '<b>Export…</b>: the data as CSV or the plot as an image, to share from the phone',
                '<b>Exporter…</b> : les données en CSV ou le graphique en image, à partager depuis le téléphone',
                '<b>Exportar…</b>: los datos en CSV o el gráfico como imagen, para compartir desde el teléfono',
                '<b>Esporta…</b>: i dati in CSV o il grafico come immagine, da condividere dal telefono',
                '<b>导出…</b>：数据存为 CSV 或图表存为图片，可直接从手机分享',
            ));
            await d.tap(exportButton, { after: 300 });
            if (!await d.until(() => d.$('.modal-overlay .modal-dialog-plot-export'), 5000)) throw new Error('guide: the export dialog did not open');
            await d.wait(3000);
        },
    },

    {
        id: 'tablet', g: 'phone', icon: '▭', est: 22000, device: 'tablet',
        t: say('On a tablet: the full workspace', 'Sur tablette : tout l’espace de travail', 'En una tableta: todo el espacio de trabajo', 'Su un tablet: tutto lo spazio di lavoro', '在平板上：完整的工作区'),
        d: say(
            'A tablet is large enough for the full workspace: the side panel, several panels side by side, every menu — the same layout as on a computer, with a finger for a mouse. Press and hold a variable to drag it onto a panel; on a plot, one finger pans, two pinch, a double tap fits. Linked time axes follow from panel to panel as they do with a mouse.',
            'Une tablette est assez grande pour tout l’espace de travail : le panneau latéral, plusieurs panneaux côte à côte, tous les menus — la même disposition que sur un ordinateur, avec le doigt pour souris. Appuyez longuement sur une variable pour la faire glisser sur un panneau ; sur un graphique, un doigt déplace, deux pincent, un double toucher ajuste. Les axes de temps liés se suivent d’un panneau à l’autre comme avec une souris.',
            'Una tableta es lo bastante grande para todo el espacio de trabajo: el panel lateral, varios paneles lado a lado, todos los menús — la misma disposición que en una computadora, con el dedo en lugar del ratón. Mantenga apretada una variable para arrastrarla a un panel; en un gráfico, un dedo desplaza, dos pellizcan, un doble toque ajusta. Los ejes de tiempo vinculados se siguen de un panel a otro como con el ratón.',
            'Un tablet è abbastanza grande per tutto lo spazio di lavoro: il pannello laterale, più pannelli affiancati, tutti i menu — la stessa disposizione di un computer, con il dito al posto del mouse. Tieni premuta una variabile per trascinarla su un pannello; su un grafico, un dito sposta, due pizzicano, un doppio tocco adatta. Gli assi temporali collegati si seguono da un pannello all’altro come con il mouse.',
            '平板的屏幕足以容纳完整的工作区：侧栏、并排的多个面板、所有菜单——与电脑上相同的布局，只是用手指代替鼠标。按住变量即可把它拖到面板上；在图表上，单指平移，双指捏合，双击自适应。联动的时间轴在面板之间同步，和用鼠标时一样。',
        ),
        async setup(d) {
            await d.loadText('thermal_loop.csv', thermalLoopCsv());
            // The frame is a tablet on its side, and the layout is the app's own
            // choice for that size: the demo is about the desktop one.
            if (d.app._compactIsActive()) throw new Error('guide: a tablet on its side got the phone layout');
        },
        async run(d) {
            const pm = d.app.plotManager;
            const plot = (i) => pm.plots.get(d.panel(i)?.dataset.id);
            // The time shown by a panel, in milliseconds.
            const span = (i) => {
                const axis = plot(i)?.div?._fullLayout?.xaxis;
                if (!axis) return null;
                const [lo, hi] = axis.range.map((v) => axis.r2l(v));
                return { lo, hi, width: hi - lo };
            };
            const drawn = async (i, traces) => {
                if (!await d.until(() => plot(i)?.traces.length === traces && plot(i).div?._fullLayout, 6000)) {
                    throw new Error(`guide: panel ${i} did not get its signal`);
                }
            };

            d.say(say(
                'Press and hold a signal, then drag it onto the panel',
                'Appuyez longuement sur un signal, puis glissez-le sur le panneau',
                'Mantenga apretada una señal y arrástrela al panel',
                'Tieni premuto un segnale e trascinalo sul pannello',
                '按住一个信号，然后把它拖到面板上',
            ));
            await d.wait(900);
            await d.plot('T_in', 0, { ms: 800, after: 300 });
            await drawn(0, 1);
            await d.plot('T_out', 0, { ms: 800, after: 300 });
            await drawn(0, 2);

            const split = d.panel(0).querySelectorAll('.layout-panel-toolbar > .layout-toolbar-btn')[2];
            d.say(say(
                '<b>▼</b> splits the panel: the flow goes below',
                '<b>▼</b> divise le panneau : le débit va en dessous',
                '<b>▼</b> divide el panel: el caudal va debajo',
                '<b>▼</b> divide il pannello: la portata va sotto',
                '<b>▼</b>拆分面板：流量放在下方',
            ));
            await d.tap(split);
            await d.until(() => d.panels().length === 2, 3000);
            await d.plot('flow_Lpm', 1, { ms: 800, after: 300 });
            await drawn(1, 1);
            await d.wait(500);
            const full = span(1);

            d.say(say(
                'Pinch a plot: the linked time axis follows below',
                'Pincez un graphique : l’axe de temps lié suit en dessous',
                'Pellizque un gráfico: el eje de tiempo vinculado lo sigue abajo',
                'Pizzica un grafico: l’asse temporale collegato segue sotto',
                '捏合一张图：下方联动的时间轴随之变化',
            ));
            await d.pinch(plotArea(plot(0).div, 0.42, 0.5), 90, 300, { ms: 1300 });
            const linked = () => span(1).width < full.width / 2 && Math.abs(span(1).lo - span(0).lo) < full.width / 100;
            if (!await d.until(linked, 5000)) throw new Error('guide: the other panel did not follow the pinch');
            await d.wait(1500);

            d.say(say(
                '<b>Analysis ▾</b> → Histogram: the menus answer a finger too',
                '<b>Analyse ▾</b> → Histogramme : les menus répondent aussi au doigt',
                '<b>Análisis ▾</b> → Histograma: los menús también responden al dedo',
                '<b>Analisi ▾</b> → Istogramma: anche i menu rispondono al dito',
                '<b>分析 ▾</b> → 直方图：菜单同样响应手指',
            ));
            await d.analysis('histogram', 1);
            if (!await d.until(() => d.panel(1).querySelectorAll('.js-plotly-plot').length >= 2 && !computing(d, 1), 8000)) {
                throw new Error('guide: no histogram on the tablet');
            }
            await d.wait(2400);
        },
    },
];
