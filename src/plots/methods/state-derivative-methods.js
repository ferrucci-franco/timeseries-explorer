// The derivative of each state variable in the state animation: where the
// arrow of dx/dt reads its components.
//
// In order: the signal the file names as the derivative (Modelica's der(x));
// else the signal of the file that IS the derivative — found by comparing
// every signal with the numerical derivative of the variable, over every row;
// else the numerical derivative itself. So the arrow is drawn for any file,
// and "not found" is never the answer. Each derivative in the bar is a button:
// its menu puts another signal there, the computed derivative, or none.
//
// A file in memory computes on its arrays (the page for a few rows, the
// compute worker for many — the same functions, src/compute/analysis/
// state-derivative.js). A file in memory-saving mode reads the file: the sums
// that say which signal matches are SQL aggregates over every row
// (DuckDbSource.getDerivativeMatchSums), and the derivative is read on the
// rows the animation plays (state-trajectory-methods.js) — or, when those
// cannot be read and it plays the overview, at the overview's instants from
// the rows next to each of them (getDerivativeAtTimes), never from the
// overview's own samples. While the file is read the panel
// shows the computing pill; Cancel stops the read, and the derivative stays
// what it was.

import i18n from '../../i18n/index.js';
import { fitPopoverToViewport } from '../../ui/popover-fit.js';
import { derivativeMatchRows, stateDerivativeRows } from '../../compute/analysis/state-derivative.js';
import {
    derivativeCandidates,
    derivativeMatch,
    derivativeTimeContext,
    isComputedSource,
    resolveStateDerivatives,
} from '../../utils/state-derivative.js';

const LABELS = ['x₁', 'x₂', 'x₃'];
// Values handed to one worker job when the signals are compared (the state
// variable, the time and as many candidates as fit).
const MATCH_JOB_VALUES = 4_000_000;
// Signals listed under "Another signal…" before the filter is asked for.
const MENU_LIST_LIMIT = 200;
const MENU_CLASS = 'sa-der-menu';

const abortError = error => error?.name === 'AbortError';

export function installPlotStateDerivativeMethods(TargetClass) {
    const proto = TargetClass.prototype;

    // ─── What the derivative is ─────────────────────────────────────────

    // What a search of the derivative of `name` depends on: the variable's
    // values and the signals of the file. A lazy file's values are its table.
    proto._stateDerivativeStamp = function(fileId, name) {
        const data = this.files.get(fileId)?.data;
        const variable = data?.variables?.[name];
        if (!variable) return null;
        const meta = data._duckdb;
        return {
            ref: meta ? `${meta.tableName}\u0000${Number(meta.appendRows) || 0}` : variable.data,
            names: Object.keys(data.variables).join('\u0000'),
        };
    };

    proto._stateDerivativeFound = function(fileId, name) {
        const entry = this._stateDerivativeSearches?.get(`${fileId}\u0000${name}`);
        if (!entry) return null;
        const stamp = this._stateDerivativeStamp(fileId, name);
        if (!stamp || entry.ref !== stamp.ref || entry.names !== stamp.names) return null;
        return entry;
    };

    // The signal found to be the derivative of `name`: its name, null when no
    // signal is (or the search was cancelled), undefined when not looked for.
    proto._stateDerivativeMatched = function(fileId, name) {
        const entry = this._stateDerivativeFound(fileId, name);
        if (!entry || entry.status === 'pending') return undefined;
        return entry.match || null;
    };

    /**
     * Sets `stateSlots.dx` (the signal each derivative is read from, or null)
     * and `stateSlots.dxSource` (where it comes from, utils/state-derivative.js)
     * from the user's choices and the file. Returns the state variables whose
     * derivative is still to be looked for among the file's signals.
     */
    proto._resolveStateDerivatives = function(plot) {
        const slots = plot?.stateSlots;
        if (!slots) return [];
        const data = this.files.get(slots.fileId)?.data;
        const variables = data?.variables || {};
        const resolved = resolveStateDerivatives({
            x: slots.x || [],
            choices: slots.dxChoice || {},
            has: name => !!variables[name],
            named: name => this.parser?.findDerivative?.(name, variables) || null,
            matched: name => this._stateDerivativeMatched(slots.fileId, name),
        });
        slots.dx = resolved.dx;
        slots.dxSource = resolved.sources;
        // A choice whose state variable is gone, or whose signal is: forgotten.
        if (slots.dxChoice) {
            for (const [name, choice] of Object.entries(slots.dxChoice)) {
                const gone = !slots.x.includes(name) || (choice?.source === 'signal' && data && !variables[choice.name]);
                if (gone) delete slots.dxChoice[name];
            }
            if (!Object.keys(slots.dxChoice).length) delete slots.dxChoice;
        }
        return resolved.unknown;
    };

    /**
     * The derivative of state variable `stateName`, as the user (or the AI)
     * sets it: { source: 'auto' } (what the file gives), { source: 'signal',
     * name }, { source: 'computed' } or { source: 'none' }.
     */
    proto._setStateDerivativeChoice = function(panelId, stateName, choice) {
        const plot = this.plots.get(panelId);
        const slots = plot?.stateSlots;
        if (!slots?.x?.includes(stateName)) return false;
        const data = this.files.get(slots.fileId)?.data;
        const source = choice?.source || 'auto';
        const choices = { ...(slots.dxChoice || {}) };
        if (source === 'signal') {
            if (!choice.name || !data?.variables?.[choice.name]) return false;
            choices[stateName] = { source: 'signal', name: choice.name };
        } else if (source === 'computed' || source === 'none') {
            choices[stateName] = { source };
        } else {
            delete choices[stateName];
        }
        slots.dxChoice = choices;
        // Asking again is what starts a cancelled read again.
        const key = `${slots.fileId}\u0000${stateName}`;
        if (this._stateDerivativeSearches?.get(key)?.status === 'cancelled') this._stateDerivativeSearches.delete(key);
        if (this._stateDerivativeValues?.get(key)?.cancelled) this._stateDerivativeValues.delete(key);
        this._applyStateDerivatives(panelId, plot, { retry: true });
        return true;
    };

    // The choice is taken, or a search has ended: the bar says it, the arrow
    // follows, and what is still unknown is looked for.
    proto._applyStateDerivatives = function(panelId, plot, { retry = false } = {}) {
        if (!plot || plot.mode !== 'state-anim' || !plot.stateSlots) return;
        const unknown = this._resolveStateDerivatives(plot);
        // A file in memory-saving mode: the derivative is read on the rows the
        // animation plays (state-trajectory-methods.js).
        this._ensureStateTrajectory(panelId, plot, { retry });
        this._renderStateSlotBar(panelId, plot);
        this._redrawStateAnimation(plot);
        if (unknown.length) this._findStateDerivatives(panelId, plot, unknown);
    };

    proto._redrawStateAnimation = function(plot) {
        if (!plot?.div || plot.mode !== 'state-anim' || !plot.div.data) return;
        // Not while it plays: the next frame draws it.
        if (plot.animPlaying) return;
        try {
            this._stateAnimUpdateFrame(plot, plot.animFrame || 0);
        } catch (error) {
            console.warn('[state-animation] redraw failed:', error);
        }
    };

    proto._refreshStateSlotBars = function(fileId) {
        for (const [panelId, plot] of this.plots) {
            if (plot.mode === 'state-anim' && plot.stateSlots?.fileId === fileId) this._renderStateSlotBar(panelId, plot);
        }
    };

    // Every state animation of the file draws its frame again (a computed
    // derivative has arrived).
    proto._redrawStateAnimationsOf = function(fileId) {
        for (const plot of this.plots.values()) {
            if (plot.mode === 'state-anim' && plot.stateSlots?.fileId === fileId) this._redrawStateAnimation(plot);
        }
    };

    // ─── Reading the file: the pill ────────────────────────────────────

    // Work of the panel that reads the file or a worker: the computing pill
    // is up while there is any.
    proto._stateDerivativeBusy = function(plot, delta) {
        if (!plot) return;
        plot._stateDerivativeWork = Math.max(0, (plot._stateDerivativeWork || 0) + delta);
        const busy = plot._stateDerivativeWork > 0 && plot.mode === 'state-anim';
        this._setAnalysisComputing(plot, busy, { label: plot._stateBusyLabel || i18n.t('saDerSearching') });
    };

    // ─── Which signal of the file is the derivative ────────────────────

    proto._eagerDerivativeMatch = async function(data, name, signal) {
        const values = data.variables[name].data;
        const n = values?.length || 0;
        const candidates = derivativeCandidates(data, name);
        if (!n || !candidates.length) return null;
        const context = derivativeTimeContext(data, n);
        const perJob = Math.max(1, Math.floor(MATCH_JOB_VALUES / n) - 2);
        const sums = [];
        let rows = 0;
        for (let at = 0; at < candidates.length; at += perJob) {
            const batch = candidates.slice(at, at + perJob);
            const sources = [values, ...(context.values ? [context.values] : []), ...batch.map(c => data.variables[c].data)];
            const [result] = await this._analysisKernelOnRows({
                op: 'analysis:derivativeMatch',
                kernel: derivativeMatchRows,
                sources,
                start: 0,
                end: n,
                signal,
                payload: (arrays) => {
                    const rest = arrays.slice(1);
                    const time = context.values ? rest.shift() : null;
                    return { states: [arrays[0]], candidates: rest, time, kind: context.kind };
                },
            });
            rows = result.rows;
            sums.push(...result.sums);
        }
        return derivativeMatch(candidates, sums, rows)?.name ?? null;
    };

    proto._lazyDerivativeMatch = async function(data, name, signal) {
        const source = data._duckdb.source;
        const candidates = derivativeCandidates(data, name);
        if (!candidates.length) return null;
        const kind = derivativeTimeContext(data, NaN).kind;
        const result = await source.getDerivativeMatchSums(data, name, candidates, { kind, signal });
        if (!result) return null;
        return derivativeMatch(candidates, result.sums, result.rows)?.name ?? null;
    };

    // Whether the variable's values are the file's own rows read by SQL (a
    // lazy file's signal), or the arrays in memory.
    proto._stateDerivativeReadsFile = function(fileId, name) {
        const data = this.files.get(fileId)?.data;
        const source = data?._duckdb?.source;
        return !!source && !!source.hasSqlValue?.(data.variables?.[name]);
    };

    /**
     * Looks, among the signals of the file, for the derivative of each of
     * `names` (state variables of the panel). The result is kept per file and
     * variable, so every panel animating it reads one search.
     */
    proto._findStateDerivatives = async function(panelId, plot, names) {
        const slots = plot.stateSlots;
        const fileId = slots.fileId;
        const data = this.files.get(fileId)?.data;
        if (!data) return;
        if (!this._stateDerivativeSearches) this._stateDerivativeSearches = new Map();
        const cancelSeq = plot._analysisCancelSeq || 0;
        const signal = this._analysisSignal(plot);
        const waits = [];
        for (const name of names) {
            const key = `${fileId}\u0000${name}`;
            const running = this._stateDerivativeFound(fileId, name);
            if (running?.status === 'pending') {
                waits.push(running.promise);
                continue;
            }
            const stamp = this._stateDerivativeStamp(fileId, name);
            if (!stamp) continue;
            const entry = { ...stamp, status: 'pending', match: null, promise: null };
            const lazy = this._stateDerivativeReadsFile(fileId, name);
            const many = lazy || this._analysisUsesWorker(data.variables[name].data?.length || 0);
            if (many) this._stateDerivativeBusy(plot, 1);
            entry.promise = (lazy ? this._lazyDerivativeMatch(data, name, signal) : this._eagerDerivativeMatch(data, name, signal))
                .then((match) => {
                    entry.status = 'done';
                    entry.match = match;
                })
                .catch((error) => {
                    if (abortError(error)) {
                        // Cancel: not looked for again until the file or the
                        // variable changes. A panel that went away: forgotten.
                        if ((plot._analysisCancelSeq || 0) !== cancelSeq) entry.status = 'cancelled';
                        else if (this._stateDerivativeSearches.get(key) === entry) this._stateDerivativeSearches.delete(key);
                        return;
                    }
                    console.warn('[state-animation] could not look for the derivative:', error);
                    entry.status = 'done';
                })
                .finally(() => {
                    if (many) this._stateDerivativeBusy(plot, -1);
                });
            this._stateDerivativeSearches.set(key, entry);
            waits.push(entry.promise);
        }
        if (!waits.length) return;
        // The bar says a search is on.
        this._renderStateSlotBar(panelId, plot);
        await Promise.allSettled(waits);
        // Every panel animating these variables takes the result.
        for (const [id, other] of this.plots) {
            if (other.mode !== 'state-anim' || other.stateSlots?.fileId !== fileId) continue;
            if (!other.stateSlots.x.some(name => names.includes(name))) continue;
            if (!other.div) continue;
            const unknown = this._resolveStateDerivatives(other);
            this._ensureStateTrajectory(id, other);
            this._renderStateSlotBar(id, other);
            this._redrawStateAnimation(other);
            // A search that was dropped with another panel: this one asks again.
            if (unknown.length && other !== plot) this._findStateDerivatives(id, other, unknown);
        }
    };

    // ─── The computed derivative ───────────────────────────────────────

    /**
     * d(name)/dt, one value per sample the animation shows, before the file's
     * transform — or null while it is being computed (the frame is drawn
     * again when it arrives) or when it cannot be.
     */
    proto._stateComputedDerivative = function(plot, fileId, name) {
        const data = this.files.get(fileId)?.data;
        const variable = data?.variables?.[name];
        if (!variable || variable.kind === 'parameter' || variable.kind === 'abscissa') return null;
        const values = variable.data;
        const n = values?.length || 0;
        if (!n) return null;
        const lazy = this._stateDerivativeReadsFile(fileId, name);
        const context = derivativeTimeContext(data, n);
        // A lazy file: the instants of the overview, whose rows are read.
        const timeRef = lazy ? (this._getTimeVar(fileId)?.data || null) : context.values;
        if (!this._stateDerivativeValues) this._stateDerivativeValues = new Map();
        const key = `${fileId}\u0000${name}`;
        const cached = this._stateDerivativeValues.get(key);
        if (cached && cached.source === values && cached.time === timeRef) return cached.values;

        const entry = { source: values, time: timeRef, values: null };
        this._stateDerivativeValues.set(key, entry);
        const many = lazy || this._analysisUsesWorker(n);
        if (!many) {
            entry.values = stateDerivativeRows({ values, time: context.values, kind: context.kind });
            return entry.values;
        }
        const signal = this._analysisSignal(plot);
        const cancelSeq = plot._analysisCancelSeq || 0;
        this._stateDerivativeBusy(plot, 1);
        const job = lazy
            ? data._duckdb.source.getDerivativeAtTimes(data, name, timeRef || [], { kind: derivativeTimeContext(data, NaN).kind, signal })
            : this._analysisKernelOnRows({
                op: 'analysis:stateDerivative',
                kernel: stateDerivativeRows,
                sources: [values, ...(context.values ? [context.values] : [])],
                start: 0,
                end: n,
                signal,
                payload: ([x, time = null]) => ({ values: x, time, kind: context.kind }),
            });
        Promise.resolve(job)
            .then((result) => {
                if (this._stateDerivativeValues.get(key) !== entry) return;
                entry.values = result && result.length === n ? result : null;
                this._redrawStateAnimationsOf(fileId);
            })
            .catch((error) => {
                if (!abortError(error)) {
                    console.warn('[state-animation] could not compute the derivative:', error);
                    return;
                }
                if (this._stateDerivativeValues.get(key) !== entry) return;
                if ((plot._analysisCancelSeq || 0) !== cancelSeq) {
                    // Cancel: the entry stays, empty, so nothing starts the
                    // read again until the values change or it is asked for.
                    entry.cancelled = true;
                    this._refreshStateSlotBars(fileId);
                } else {
                    // The panel went away: another one animating it asks again.
                    this._stateDerivativeValues.delete(key);
                    this._redrawStateAnimationsOf(fileId);
                }
            })
            .finally(() => this._stateDerivativeBusy(plot, -1));
        return null;
    };

    /**
     * The values the arrow of dx/dt reads for state variable `index`, as the
     * animation shows the file (its gain and sign, the samples it keeps), or
     * null when there are none (no derivative chosen, or not computed yet).
     */
    proto._stateDerivativeSeries = function(plot, index) {
        const slots = plot?.stateSlots;
        if (!slots) return null;
        const fileId = slots.fileId;
        const data = this.files.get(fileId)?.data;
        // A file in memory-saving mode: the rows of the trajectory it plays.
        const onRows = this._stateTrajectoryDerivative(plot, index);
        if (onRows !== undefined) return onRows;
        const signalName = slots.dx?.[index];
        if (signalName) {
            if (!data?.variables?.[signalName]) return null;
            return this._getTransformedVariableData(fileId, signalName, { includeYOffset: false });
        }
        if (!isComputedSource(slots.dxSource?.[index])) return null;
        // The trajectory is being read, or its read was cancelled: the file is
        // not read a second time for the instants of the overview.
        const reading = plot._stateTraj?.status;
        if (reading === 'pending' || reading === 'cancelled') return null;
        const name = slots.x[index];
        const raw = this._stateComputedDerivative(plot, fileId, name);
        if (!raw) return null;
        const transform = this._fileTransform(fileId);
        const gain = transform.gain * (this.isVariableSignInverted?.(fileId, name) ? -1 : 1);
        const indexes = this._getTransformIndexDataForVariable(fileId, name).indexes || null;
        if (!indexes && gain === 1) return raw;
        const entry = this._stateDerivativeValues.get(`${fileId}\u0000${name}`);
        const shown = entry?.shown;
        if (shown && shown.raw === raw && shown.gain === gain && shown.indexes === indexes) return shown.values;
        const scale = value => (Number.isFinite(value) ? value * gain : value);
        const values = indexes ? indexes.map(i => scale(raw[i])) : Array.from(raw, scale);
        if (entry) entry.shown = { raw, gain, indexes, values };
        return values;
    };

    // The derivative vector at `frame`: one number per dimension, or null
    // when a component has no derivative (then no arrow is drawn).
    proto._stateDerivativeAt = function(plot, frame, dim) {
        const out = [];
        for (let i = 0; i < dim; i++) {
            const series = this._stateDerivativeSeries(plot, i);
            if (!series) return null;
            out.push(series[frame] || 0);
        }
        return out;
    };

    // ─── The bar ──────────────────────────────────────────────────────

    // How a derivative is named in the bar and in the menu.
    proto._stateDerivativeLabel = function(slots, index) {
        const source = slots.dxSource?.[index];
        if (slots.dx?.[index]) return slots.dx[index];
        if (isComputedSource(source)) return `d(${slots.x[index]})/dt`;
        return '—';
    };

    proto._renderStateSlotBar = function(panelId, plot) {
        const slotBar = plot?.stateSlotBar;
        const slots = plot?.stateSlots;
        if (!slotBar || !slots) return;
        const dim = plot.stateAnimDim || 2;
        const esc = text => this._escapeHTML(text);
        const xCells = slots.x.slice(0, dim).map((name, i) =>
            `${LABELS[i]} = <span class="sa-slot-var">${esc(name)}</span>`);
        const dxCells = slots.x.slice(0, dim).map((name, i) => {
            const source = slots.dxSource?.[i] || 'calc';
            const searching = source === 'calc' && this._stateDerivativeFound(slots.fileId, name)?.status === 'pending';
            const column = plot._stateTraj?.columns?.get(slots.dx?.[i] ? `s\u0000${slots.dx[i]}` : `c\u0000${name}`);
            const cancelled = column?.status === 'cancelled'
                || (isComputedSource(source) && this._stateDerivativeValues?.get(`${slots.fileId}\u0000${name}`)?.cancelled);
            const tagKey = searching ? 'saDerTagSearching' : cancelled ? 'saDerTagCancelled'
                : ({ match: 'saDerTagAuto', calc: 'saDerTagComputed', computed: 'saDerTagComputed', none: 'saDerTagNone' })[source];
            const tag = tagKey ? `<span class="sa-der-tag">${esc(i18n.t(tagKey))}</span>` : '';
            const title = i18n.t('saDerChoose').replace('{name}', name);
            return `<span class="sa-der-cell">d${LABELS[i]}/dt = `
                + `<button type="button" class="sa-der-chip sa-der-${source}" data-slot="${i}" data-source="${source}"`
                + ` aria-haspopup="menu" title="${esc(title)}" aria-label="${esc(`${title}: ${this._stateDerivativeLabel(slots, i)}`)}">`
                + `<span class="sa-der-name">${esc(this._stateDerivativeLabel(slots, i))}</span>${tag}`
                + '<span class="sa-der-caret" aria-hidden="true">▾</span></button></span>';
        });
        slotBar.innerHTML = `<div class="sa-slot-row"><b>${esc(i18n.t('saStateLabel'))}</b> ${xCells.join(' &nbsp;·&nbsp; ')}</div>`
            + `<div class="sa-slot-row sa-slot-row-der"><b>dx/dt:</b> ${dxCells.join(' &nbsp;·&nbsp; ')}</div>`
            + this._stateRowsNoteHTML(plot);
        // The bar's buttons are new ones: a menu open on one of them moves to
        // its new button, and says what has been found meanwhile.
        const open = this._stateDerivativeMenuOpen;
        if (open && open.panelId === panelId) {
            const chip = slotBar.querySelector(`.sa-der-chip[data-slot="${open.index}"]`);
            this._closeStateDerivativeMenu();
            if (chip) this._openStateDerivativeMenu(panelId, chip);
        }
        if (!slotBar._derivativeMenuBound) {
            slotBar._derivativeMenuBound = true;
            slotBar.addEventListener('click', (event) => {
                // "Read the file": after a Cancel, the trajectory is read again.
                if (event.target.closest?.('.sa-rows-read')) {
                    event.preventDefault();
                    this._ensureStateTrajectory(panelId, plot, { retry: true });
                    this._renderStateSlotBar(panelId, plot);
                    return;
                }
                const chip = event.target.closest?.('.sa-der-chip');
                if (!chip || !slotBar.contains(chip)) return;
                event.preventDefault();
                event.stopPropagation();
                // The button of the menu that is open closes it.
                if (chip.getAttribute('aria-expanded') === 'true') {
                    this._closeStateDerivativeMenu();
                    return;
                }
                this._openStateDerivativeMenu(panelId, chip);
            });
        }
    };

    proto._closeStateDerivativeMenu = function() {
        this._stateDerivativeMenuClose?.();
    };

    /**
     * The menu of one derivative: the signal found for it, the computed
     * derivative, none, or another signal of the file (with a filter).
     */
    proto._openStateDerivativeMenu = function(panelId, chip) {
        this._closeStateDerivativeMenu();
        const plot = this.plots.get(panelId);
        const slots = plot?.stateSlots;
        const index = Number(chip.dataset.slot);
        const stateName = slots?.x?.[index];
        if (!stateName) return null;
        const data = this.files.get(slots.fileId)?.data;
        const variables = data?.variables || {};
        const source = slots.dxSource?.[index] || 'calc';
        const current = slots.dx?.[index] || null;
        const named = this.parser?.findDerivative?.(stateName, variables) || null;
        // The menu says which signal of the file is the derivative: not
        // looked for yet (the user chose before, or the file has changed
        // since), it is now. The bar is drawn again, with a new button.
        if (!named && !this._stateDerivativeFound(slots.fileId, stateName)) {
            this._findStateDerivatives(panelId, plot, [stateName]);
            chip = plot.stateSlotBar?.querySelector(`.sa-der-chip[data-slot="${index}"]`) || chip;
        }
        const search = this._stateDerivativeFound(slots.fileId, stateName);
        const matched = search?.status === 'done' ? search.match : null;

        let place = () => {};
        const menu = document.createElement('div');
        menu.className = MENU_CLASS;
        menu.setAttribute('role', 'menu');
        menu.dataset.panel = String(panelId);
        menu.dataset.slot = String(index);
        const close = (closeEvent = null) => {
            if (closeEvent?.type === 'pointerdown' && (menu.contains(closeEvent.target) || chip.contains(closeEvent.target))) return;
            if (closeEvent?.type === 'keydown' && closeEvent.key !== 'Escape') return;
            menu.remove();
            document.removeEventListener('pointerdown', close, true);
            document.removeEventListener('keydown', close, true);
            window.removeEventListener('resize', replace);
            if (this._stateDerivativeMenuClose === close) {
                this._stateDerivativeMenuClose = null;
                this._stateDerivativeMenuOpen = null;
            }
            chip.setAttribute('aria-expanded', 'false');
            if (closeEvent?.type === 'keydown' && chip.isConnected) chip.focus?.();
        };
        // A resize (the app sends one itself when a dialog closes) moves the
        // menu with its button; a button that is gone takes its menu with it.
        const replace = () => (chip.isConnected ? place() : close());
        const pick = (choice) => {
            close();
            this._setStateDerivativeChoice(panelId, stateName, choice);
        };

        const title = document.createElement('div');
        title.className = 'sa-der-menu-title';
        title.textContent = i18n.t('saDerMenuTitle').replace('{name}', stateName);
        menu.appendChild(title);

        const addItem = ({ label, note = '', checked = false, pickId, onClick }) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'sa-der-item';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', checked ? 'true' : 'false');
            if (pickId) item.dataset.pick = pickId;
            const mark = document.createElement('span');
            mark.className = 'sa-der-check';
            mark.setAttribute('aria-hidden', 'true');
            mark.textContent = checked ? '✓' : '';
            const text = document.createElement('span');
            text.className = 'sa-der-item-text';
            const main = document.createElement('span');
            main.className = 'sa-der-item-label';
            main.textContent = label;
            text.appendChild(main);
            if (note) {
                const small = document.createElement('span');
                small.className = 'sa-der-item-note';
                small.textContent = note;
                text.appendChild(small);
            }
            item.append(mark, text);
            item.addEventListener('click', onClick);
            menu.appendChild(item);
            return item;
        };

        // What the file gives: the derivative it names, or the signal that
        // matches. Picking it is "automatic" again.
        if (named) {
            addItem({
                label: named, note: i18n.t('saDerNoteNamed'), checked: source === 'der', pickId: 'auto',
                onClick: () => pick({ source: 'auto' }),
            });
        } else if (matched) {
            addItem({
                label: matched, note: i18n.t('saDerNoteMatch').replace('{name}', stateName), checked: source === 'match', pickId: 'auto',
                onClick: () => pick({ source: 'auto' }),
            });
        } else if (search?.status === 'pending') {
            const note = document.createElement('div');
            note.className = 'sa-der-menu-note';
            note.textContent = i18n.t('saDerSearching');
            menu.appendChild(note);
        } else if (search?.status === 'cancelled') {
            // The search was cancelled: it starts again only when asked.
            addItem({
                label: i18n.t('saDerSearchAgain'), note: i18n.t('saDerNoteSearchAgain'), pickId: 'search',
                onClick: () => pick({ source: 'auto' }),
            });
        }
        addItem({
            label: `d(${stateName})/dt`, note: i18n.t('saDerNoteComputed').replace('{name}', stateName),
            checked: isComputedSource(source), pickId: 'computed',
            // With nothing in the file, computed is what "automatic" gives.
            onClick: () => pick(!named && !matched && search?.status === 'done' ? { source: 'auto' } : { source: 'computed' }),
        });
        addItem({
            label: i18n.t('saDerNone'), note: i18n.t('saDerNoteNone'), checked: source === 'none', pickId: 'none',
            onClick: () => pick({ source: 'none' }),
        });

        // Another signal of the file.
        const other = addItem({
            label: i18n.t('saDerOther'), checked: source === 'signal', pickId: 'other',
            note: source === 'signal' ? current : '',
            onClick: () => {
                const open = panel.hidden;
                panel.hidden = !open;
                other.setAttribute('aria-expanded', open ? 'true' : 'false');
                if (open) {
                    renderList();
                    filter.focus();
                }
                place();
            },
        });
        other.classList.add('sa-der-item-other');
        other.setAttribute('role', 'menuitem');
        other.removeAttribute('aria-checked');
        other.setAttribute('aria-expanded', 'false');
        const panel = document.createElement('div');
        panel.className = 'sa-der-other';
        panel.hidden = true;
        const filter = document.createElement('input');
        filter.type = 'search';
        filter.className = 'sa-der-filter';
        filter.placeholder = i18n.t('saDerFilter');
        filter.setAttribute('aria-label', i18n.t('saDerFilter'));
        filter.autocomplete = 'off';
        filter.spellcheck = false;
        const list = document.createElement('div');
        list.className = 'sa-der-list';
        panel.append(filter, list);
        menu.appendChild(panel);
        const names = derivativeCandidates(data, stateName);
        const renderList = () => {
            const text = filter.value.trim().toLowerCase();
            const found = text ? names.filter(name => name.toLowerCase().includes(text)) : names;
            list.textContent = '';
            for (const name of found.slice(0, MENU_LIST_LIMIT)) {
                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'sa-der-signal';
                item.setAttribute('role', 'menuitemradio');
                item.setAttribute('aria-checked', name === current ? 'true' : 'false');
                item.dataset.signal = name;
                item.textContent = name;
                item.title = name;
                item.addEventListener('click', () => pick(name === named || name === matched ? { source: 'auto' } : { source: 'signal', name }));
                list.appendChild(item);
            }
            if (!found.length || found.length > MENU_LIST_LIMIT) {
                const note = document.createElement('div');
                note.className = 'sa-der-menu-note';
                note.textContent = found.length
                    ? i18n.t('saDerMore').replace('{count}', String(found.length - MENU_LIST_LIMIT))
                    : i18n.t('saDerNoSignal');
                list.appendChild(note);
            }
        };
        filter.addEventListener('input', renderList);
        // Typing in the filter is not a key of the plot.
        for (const type of ['keydown', 'keyup', 'keypress']) {
            filter.addEventListener(type, (event) => { if (event.key !== 'Escape') event.stopPropagation(); });
        }

        document.body.appendChild(menu);
        place = () => {
            const rect = chip.getBoundingClientRect();
            menu.style.maxHeight = '';
            const left = Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8);
            menu.style.left = `${Math.max(8, left)}px`;
            menu.style.top = `${Math.max(8, rect.bottom + 4)}px`;
            fitPopoverToViewport(menu, { minHeight: 160 });
        };
        place();
        chip.setAttribute('aria-expanded', 'true');
        this._stateDerivativeMenuClose = close;
        this._stateDerivativeMenuOpen = { panelId, index };
        // The menu opens on the button's click, after its press: a press from
        // now on is another one, and outside the menu and its button it closes.
        document.addEventListener('keydown', close, true);
        document.addEventListener('pointerdown', close, true);
        window.addEventListener('resize', replace);
        if (source === 'signal') other.click();
        return menu;
    };
}
