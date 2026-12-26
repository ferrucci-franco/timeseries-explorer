// The instants a state animation plays.
//
// A file in memory plays its rows (its arrays). A file in memory-saving mode
// has only an overview in memory — a few thousand of its rows, not evenly
// spaced — so the animation reads its trajectory from the file: every row when
// they are at most STATE_ANIM_FRAMES, else the first row, the last and one of
// every `step` (DuckDbSource.getStateTrajectory). The bar says which, and so
// does the answer an assistant reads. The derivative of each state variable is
// read on the same rows: a signal's values there, or the derivative computed
// over the rows of the FILE next to each of them.
//
// Until the trajectory has arrived, and when it cannot be read (a file whose
// rows are not in time order, a signal with no SQL form) or the read was
// cancelled, the animation plays the overview, and the bar says so: "overview:
// n of N rows", with a button that reads the file after a Cancel.
//
// While the file is read the panel shows the computing pill; Cancel stops the
// read, what is on screen stays, and nothing reads the file again until it is
// asked for (the button, a new choice of derivative, set_animation read_file).

import i18n from '../../i18n/index.js';
import Plotly from '../../vendor/plotly.js';
import { derivativeTimeContext, isComputedSource } from '../../utils/state-derivative.js';

// Frames of a trajectory read from a file: three state variables and their
// derivatives are then about 10 MB, and a frame is found in 17 steps.
export const STATE_ANIM_FRAMES = 200_000;

const abortError = error => error?.name === 'AbortError';
const signalColumn = name => `s\u0000${name}`;
const computedColumn = name => `c\u0000${name}`;

export function installPlotStateTrajectoryMethods(TargetClass) {
    const proto = TargetClass.prototype;

    proto._stateTrajectoryBudget = function() {
        const set = Number(this._stateTrajectoryFrames);
        return Number.isFinite(set) && set >= 2 ? Math.round(set) : STATE_ANIM_FRAMES;
    };

    // What the trajectory of the panel depends on, or null when the animation
    // plays the arrays in memory (a file in memory, or no state yet).
    proto._stateTrajectoryBase = function(plot) {
        const slots = plot?.stateSlots;
        const dim = plot?.stateAnimDim || 2;
        if (plot?.mode !== 'state-anim' || !slots?.fileId || (slots.x || []).length < dim) return null;
        const entry = this.files.get(slots.fileId);
        const data = entry?.data;
        const meta = data?._duckdb;
        if (!meta?.source?.getStateTrajectory) return null;
        const names = slots.x.slice(0, dim);
        if (names.some(name => !data.variables?.[name])) return null;
        const signs = Object.keys(data.variables).filter(name => this.isVariableSignInverted?.(slots.fileId, name));
        return {
            fileId: slots.fileId,
            names,
            sql: names.every(name => meta.source.hasSqlValue?.(data.variables[name])),
            key: [
                slots.fileId,
                meta.tableName,
                Number(meta.appendRows) || 0,
                Number(meta.appendBytes) || 0,
                Number(meta.totalRows) || '',
                names.join('\u001f'),
                this._stateTrajectoryBudget(),
                JSON.stringify(this._normalizeFileTransform(entry.transform)),
                signs.join('\u001f'),
            ].join('\u001e'),
        };
    };

    // The trajectory whose rows are on screen, or null (the overview is).
    proto._stateTrajectoryShown = function(plot) {
        const traj = plot?._stateTraj;
        if (!traj || traj.status !== 'done') return null;
        return traj.key === this._stateTrajectoryBase(plot)?.key ? traj : null;
    };

    // The values the animation plays for a state variable, and their instants.
    proto._stateSeries = function(plot, name) {
        const traj = this._stateTrajectoryShown(plot);
        if (traj) return traj.values.get(name) || [];
        return this._getTransformedVariableData(plot.stateSlots.fileId, name);
    };

    proto._stateTimes = function(plot) {
        const traj = this._stateTrajectoryShown(plot);
        if (traj) return traj.time;
        return this._getTransformedTimeDataForVariable(plot.stateSlots.fileId, plot.stateSlots.x?.[0]);
    };

    // The derivative columns the arrow needs now: Map(column → [kind, name]).
    proto._stateTrajectoryColumns = function(plot) {
        const slots = plot.stateSlots;
        const dim = plot.stateAnimDim || 2;
        const wanted = new Map();
        for (let i = 0; i < Math.min(dim, slots.x.length); i++) {
            if (slots.dx?.[i]) wanted.set(signalColumn(slots.dx[i]), ['signal', slots.dx[i]]);
            else if (isComputedSource(slots.dxSource?.[i])) wanted.set(computedColumn(slots.x[i]), ['computed', slots.x[i]]);
        }
        return wanted;
    };

    /**
     * The derivative of state variable `index` on the rows of the trajectory:
     * its values, null while they are read (or when they cannot be), or
     * undefined when the animation is not playing a trajectory.
     */
    proto._stateTrajectoryDerivative = function(plot, index) {
        const traj = this._stateTrajectoryShown(plot);
        if (!traj) return undefined;
        const slots = plot.stateSlots;
        const column = slots.dx?.[index] ? signalColumn(slots.dx[index])
            : isComputedSource(slots.dxSource?.[index]) ? computedColumn(slots.x[index]) : null;
        const entry = column ? traj.columns.get(column) : null;
        return entry?.status === 'done' ? entry.values : null;
    };

    // Whether the file is being read for the panel's trajectory.
    proto._stateTrajectoryReading = function(plot) {
        const traj = plot?._stateTraj;
        if (!traj) return false;
        return traj.status === 'pending' || [...traj.columns.values()].some(column => column.status === 'pending');
    };

    proto._stateTrajectoryBusy = function(plot, delta) {
        if (!plot) return;
        plot._stateTrajectoryWork = Math.max(0, (plot._stateTrajectoryWork || 0) + delta);
        // One pill for the panel: the search for a derivative has its own count.
        plot._stateBusyLabel = plot._stateTrajectoryWork > 0 ? i18n.t('saRowsReadingPill') : null;
        this._stateDerivativeBusy(plot, delta);
    };

    /**
     * Reads what the animation of the panel needs from the file and is not
     * there yet: the trajectory, then the derivative columns. `retry` reads
     * again what a Cancel stopped.
     */
    proto._ensureStateTrajectory = function(panelId, plot, { retry = false } = {}) {
        const base = this._stateTrajectoryBase(plot);
        let traj = plot?._stateTraj;
        if (!base) {
            if (traj) {
                traj.controller?.abort();
                plot._stateTraj = null;
            }
            return;
        }
        if (traj && traj.key === base.key && retry && (traj.status === 'cancelled' || traj.status === 'failed')) traj = null;
        if (!traj || traj.key !== base.key) {
            // The rows on screen are those of another trajectory (other
            // variables, another crop): until this one arrives the overview
            // is played, on the instant that was showing.
            const previousTimes = plot._stateTraj?.status === 'done' ? plot._stateTraj.time : null;
            plot._stateTraj?.controller?.abort();
            traj = plot._stateTraj = {
                key: base.key, status: 'pending', why: null, controller: null,
                time: null, values: new Map(), columns: new Map(), rowCount: 0, stride: 1,
            };
            if (previousTimes) this._showStateTrajectory(panelId, plot, previousTimes);
            if (!base.sql) {
                traj.status = 'failed';
                traj.why = 'signal';
                return;
            }
            this._readStateTrajectory(panelId, plot, traj, base);
            return;
        }
        if (traj.status === 'done') this._readStateTrajectoryColumns(panelId, plot, traj, base, retry);
    };

    // A read of the file for the panel: aborted by Cancel (the panel's analysis
    // signal) or by the trajectory being replaced.
    proto._stateTrajectoryRun = function(plot, traj) {
        const controller = new AbortController();
        const outer = this._analysisSignal(plot);
        if (outer?.aborted) controller.abort();
        else outer?.addEventListener('abort', () => controller.abort(), { once: true });
        traj.controller = controller;
        return { signal: controller.signal, cancelSeq: plot._analysisCancelSeq || 0 };
    };

    proto._readStateTrajectory = async function(panelId, plot, traj, base) {
        const data = this.files.get(base.fileId)?.data;
        const source = data._duckdb.source;
        const { signal, cancelSeq } = this._stateTrajectoryRun(plot, traj);
        const current = () => plot._stateTraj === traj && this.plots.get(panelId) === plot;
        this._stateTrajectoryBusy(plot, 1);
        this._renderStateSlotBar(panelId, plot);
        try {
            const result = await source.getStateTrajectory(data, base.names, {
                maxPoints: this._stateTrajectoryBudget(),
                sourceTimeRange: this._phaseSourceTimeRange(base.fileId),
                signal,
            });
            if (!current()) return;
            if (!result) {
                traj.status = 'failed';
                traj.why = 'signal';
            } else {
                const previousTimes = this._stateTimes(plot);
                const shown = this._transformFetchedPhaseTrajectory(base.fileId, result.time, result.rowIndex, result.yByVar, base.names);
                traj.time = shown.time;
                traj.values = shown.valuesByVar;
                traj.rowCount = result.rowCount;
                traj.stride = result.stride;
                traj.status = 'done';
                this._showStateTrajectory(panelId, plot, previousTimes);
            }
        } catch (error) {
            if (!current()) return;
            if (abortError(error)) {
                // Cancel: the overview stays, until the file is asked for again.
                if ((plot._analysisCancelSeq || 0) !== cancelSeq) traj.status = 'cancelled';
                else plot._stateTraj = null;
            } else {
                console.warn('[state-animation] the trajectory could not be read from the file:', error?.message || error);
                traj.status = 'failed';
                traj.why = /sorted by time/i.test(String(error?.message || '')) ? 'order' : 'error';
            }
        } finally {
            this._stateTrajectoryBusy(plot, -1);
        }
        // (Replaced meanwhile: the read that replaced it says where it is.)
        if (this.plots.get(panelId) !== plot || (plot._stateTraj && plot._stateTraj !== traj)) return;
        this._renderStateSlotBar(panelId, plot);
        if (plot._stateTraj === traj && traj.status === 'done') this._readStateTrajectoryColumns(panelId, plot, traj, base, false);
        else this._redrawStateAnimation(plot);
    };

    proto._readStateTrajectoryColumns = async function(panelId, plot, traj, base, retry) {
        const wanted = this._stateTrajectoryColumns(plot);
        const missing = [...wanted].filter(([column]) => {
            const entry = traj.columns.get(column);
            return !entry || (retry && (entry.status === 'cancelled' || entry.status === 'failed'));
        });
        if (!missing.length) return;
        const data = this.files.get(base.fileId)?.data;
        const source = data._duckdb.source;
        const entries = missing.map(([column, [kind, name]]) => {
            const entry = { status: 'pending', values: null, kind, name };
            traj.columns.set(column, entry);
            return [column, entry];
        });
        const end = (status) => { for (const [, entry] of entries) if (entry.status === 'pending') entry.status = status; };
        const signals = entries.filter(([, e]) => e.kind === 'signal').map(([, e]) => e.name);
        const computed = entries.filter(([, e]) => e.kind === 'computed').map(([, e]) => e.name);
        const { signal, cancelSeq } = this._stateTrajectoryRun(plot, traj);
        const current = () => plot._stateTraj === traj && this.plots.get(panelId) === plot;
        this._stateTrajectoryBusy(plot, 1);
        try {
            const result = await source.getStateTrajectory(data, signals.length ? signals : [base.names[0]], {
                computed,
                kind: derivativeTimeContext(data, NaN).kind,
                maxPoints: this._stateTrajectoryBudget(),
                sourceTimeRange: this._phaseSourceTimeRange(base.fileId),
                signal,
            });
            if (!current()) return;
            if (!result) {
                end('failed');
            } else {
                // Beside the state's values: the gain and the sign of the
                // signal it is (or is the derivative of), and no y offset.
                const raw = new Map();
                const plain = new Map();
                for (const [column, entry] of entries) {
                    raw.set(column, entry.kind === 'signal' ? result.yByVar.get(entry.name) : result.derivativeByVar.get(entry.name));
                    plain.set(column, entry.name);
                }
                const columns = [...raw.keys()];
                const shown = this._transformFetchedPhaseTrajectory(base.fileId, result.time, result.rowIndex, raw, columns, { plain });
                // The same rows as the trajectory, or the file has changed.
                const same = shown.time.length === traj.time.length && result.rowCount === traj.rowCount && result.stride === traj.stride;
                for (const [column, entry] of entries) {
                    entry.values = same ? shown.valuesByVar.get(column) || null : null;
                    entry.status = entry.values ? 'done' : 'failed';
                }
            }
        } catch (error) {
            if (!current()) return;
            if (abortError(error)) {
                if ((plot._analysisCancelSeq || 0) !== cancelSeq) end('cancelled');
                else for (const [column, entry] of entries) if (traj.columns.get(column) === entry) traj.columns.delete(column);
            } else {
                console.warn('[state-animation] the derivative could not be read from the file:', error?.message || error);
                end('failed');
            }
        } finally {
            this._stateTrajectoryBusy(plot, -1);
        }
        if (!current()) return;
        this._renderStateSlotBar(panelId, plot);
        this._redrawStateAnimation(plot);
        // A derivative chosen while these were read.
        this._readStateTrajectoryColumns(panelId, plot, traj, base, false);
    };

    // The rows the animation plays have changed (the trajectory has arrived,
    // or is being read again): the chart on screen takes them, on the instant
    // it was showing, and goes on playing if it was.
    proto._showStateTrajectory = function(panelId, plot, previousTimes = null) {
        plot._stateFramesVersion = (plot._stateFramesVersion || 0) + 1;
        const times = this._stateTimes(plot);
        const n = times?.length || 0;
        if (!n) return;
        // The instant it was on — the one it left a trajectory on, if the
        // frame has not been moved since (the overview has few instants).
        const kept = plot._stateKeptInstant;
        const instant = kept && kept.frame === (plot.animFrame || 0) ? kept.instant : Number(previousTimes?.[plot.animFrame || 0]);
        plot.animFrame = Number.isFinite(instant)
            ? Math.max(0, Math.min(n - 1, this._lowerBound(times, instant)))
            : Math.max(0, Math.min(n - 1, plot.animFrame || 0));
        plot._stateKeptInstant = Number.isFinite(instant) && !this._stateTrajectoryShown(plot)
            ? { instant, frame: plot.animFrame }
            : null;
        const div = plot.div;
        if (!div?.data?.length || !div.isConnected) return;   // (not drawn yet: its first drawing reads these rows)
        const playing = !!plot.animPlaying;
        this._stopAnim(plot);
        delete plot._xAbsMax;
        delete plot._yAbsMax;
        const visual = this._stateAnimVisualData(plot);
        const is3D = (plot.stateSlots.x || []).length >= 3 && (plot.stateAnimDim || 2) === 3;
        try {
            if (is3D) {
                div.data[0].x = visual.x;
                div.data[0].y = visual.y;
                div.data[0].z = visual.z;
                Plotly.relayout(div, {
                    'scene.xaxis.range': this._rangeIncluding0([visual.x]),
                    'scene.yaxis.range': this._rangeIncluding0([visual.y]),
                    'scene.zaxis.range': this._rangeIncluding0([visual.z || []]),
                });
            } else {
                Plotly.restyle(div, { x: [visual.x], y: [visual.y] }, [0]);
            }
        } catch (error) {
            console.warn('[state-animation] the trajectory could not be drawn:', error);
        }
        const scrubber = div.closest('.state-anim-container')?.querySelector('.sa-scrubber');
        if (scrubber) scrubber.max = n - 1;
        plot._lastPlotlyUpdate = 0;
        this._stateAnimUpdateFrame(plot, plot.animFrame);
        if (playing) this._stateAnimTogglePlay(panelId);
    };

    /**
     * What the animation of the panel plays, for the bar and for an assistant:
     * { source: 'memory' | 'file' | 'overview', frames, rows, step, reading,
     *   why } — `rows` the rows of the file (in its crop), `step` the rows a
     * frame stands for (1: every row), `why` why the overview is played
     * ('reading', 'cancelled', 'order', 'signal', 'error').
     */
    proto._stateAnimationRows = function(plot) {
        const slots = plot?.stateSlots;
        const frames = slots?.x?.length ? (this._stateTimes(plot)?.length || 0) : 0;
        const meta = this.files.get(slots?.fileId)?.data?._duckdb;
        if (!meta) return { source: 'memory', frames, rows: frames, step: 1, reading: false, why: null };
        const reading = this._stateTrajectoryReading(plot);
        const traj = this._stateTrajectoryShown(plot);
        if (traj) return { source: 'file', frames, rows: traj.rowCount, step: traj.stride, reading, why: null };
        const status = plot._stateTraj?.status;
        const why = status === 'pending' ? 'reading' : status === 'cancelled' ? 'cancelled' : (plot._stateTraj?.why || 'signal');
        return { source: 'overview', frames, rows: Number(meta.totalRows) || null, step: null, reading, why };
    };

    // The line of the bar that says which rows are played (nothing when they
    // are all the rows).
    proto._stateRowsNoteHTML = function(plot) {
        const info = this._stateAnimationRows(plot);
        if (info.source === 'memory') return '';
        const esc = text => this._escapeHTML(text);
        const count = value => (value === null ? '' : i18n.formatNumber(value, { maximumFractionDigits: 0 })) || '?';
        const fill = (key) => i18n.t(key)
            .replace('{frames}', count(info.frames))
            .replace('{rows}', count(info.rows))
            .replace('{step}', count(info.step));
        if (info.source === 'file') {
            if (info.step <= 1) return '';
            return `<div class="sa-slot-row sa-slot-row-rows" data-rows="file">${esc(fill('saRowsStep'))}</div>`;
        }
        // (The rows of a file are not always counted before it is read.)
        const only = info.rows === null ? 'Only' : '';
        const text = fill(info.why === 'reading' ? `saRowsOverview${only}Reading` : `saRowsOverview${only}`);
        const whyKey = ({ order: 'saRowsWhyOrder', signal: 'saRowsWhySignal', error: 'saRowsWhyError' })[info.why];
        const why = whyKey ? i18n.t(whyKey) : '';
        const button = info.why === 'cancelled'
            ? ` <button type="button" class="sa-rows-read" title="${esc(i18n.t('saRowsReadTitle'))}">${esc(i18n.t('saRowsRead'))}</button>`
            : '';
        return `<div class="sa-slot-row sa-slot-row-rows" data-rows="overview" data-why="${esc(info.why || '')}"`
            + `${why ? ` title="${esc(why)}"` : ''}>${esc(text)}${why ? ` <span class="sa-rows-why">${esc(why)}</span>` : ''}${button}</div>`;
    };
}
