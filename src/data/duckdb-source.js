/**
 * DuckDB-WASM data source.
 *
 * Phase 1.A — drop-in CSV parser replacement.
 *
 * Produces the same `{variables, metadata, tree}` shape that `CsvParser`
 * produces, so the rest of the application keeps working untouched. Numeric
 * column data is exposed as `Float64Array` (via Apache Arrow) — a significant
 * memory and speed win over JS Array boxing.
 *
 * Browser files are registered with `BROWSER_FILEREADER` protocol so the
 * underlying `File` object is read lazily by DuckDB. Desktop CSV/Parquet files
 * can also arrive as local HTTP descriptors and are registered with DuckDB's
 * HTTP protocol, letting DuckDB request byte ranges from the Electron server
 * instead of materializing the whole file in renderer memory.
 *
 * Falls back to `CsvParser` for files DuckDB cannot detect.
 */

import * as duckdb from '@duckdb/duckdb-wasm';
import * as arrow from 'apache-arrow';
import mvpWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvpWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import ehWorkerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { csvNumberCastFormat, csvNumericCastSql } from './csv-sql-normalize.js';
import {
    applyCsvColumnTypeRescan,
    applyCsvColumnTypeScan,
    csvColumnSpecs,
    csvColumnTypeRescan,
    csvColumnTypeScan,
    csvKeptColumns,
    csvProjectionColumnSql,
    csvProjectionSql,
    csvReadCsvSql,
    csvRowFilterSql,
    csvTimeColumnName,
    csvTimeInfoFromProfile,
    csvTimeOutputSql,
} from './csv-sql-schema.js';
import {
    CALENDAR_HEATMAP_AUTO_ROW_STEPS_MS,
    CALENDAR_HEATMAP_DAY_MS,
    CALENDAR_HEATMAP_HOUR_MS,
    normalizeCalendarHeatmapRowStepMs,
} from '../utils/calendar-heatmap.js';
import { buildCsvTree, resolveCsvGrouping } from '../parsers/csv-tree-grouping.js';
import { registerDuckDbFile } from './duckdb-file-registration.js';
import {
    DUCKDB_EXTENSIONS_DIR,
    DUCKDB_EXTENSIONS_MANIFEST,
    localExtensionRepository,
    parquetUnavailableError,
} from './duckdb-extensions.js';
import { repeatedTimestampSummary } from '../utils/repeated-timestamps.js';
import { duckDbAppendGrowthLimitError } from './duckdb-live-limits.js';
import { buildPairCorrelationSql, parsePairCorrelations } from './pair-correlation-sql.js';
import {
    buildPairOriginSql,
    buildRegressionPass1Sql,
    parsePairOrigins,
    parseRegressionPass1,
    buildRegressionPass2Sql,
    parseRegressionPass2,
} from './pair-regression-sql.js';
import {
    buildTrendPass1Sql,
    parseTrendPass1,
    buildTrendPass2Sql,
    parseTrendPass2,
} from './trend-sql.js';
import { linearFromMoments, quadraticFromMoments, powerFromMoments } from '../utils/regression.js';
import { correlationFromPairMoments } from '../utils/correlation.js';
import { assembleTrend, trendBand } from '../utils/trend-fit.js';
import { buildGapSummarySql, buildMissingBucketsSql, buildStepHistogramSql } from './missing-buckets-sql.js';
import { buildRepeatedColumnsSql, repeatedColumnsFromRows } from './repeated-buckets-sql.js';
import { buildStateChangesSql, buildStateColumnsSql, buildStateValuesSql } from './state-runs-sql.js';
import { STEP_BINS_PER_EFOLD } from '../utils/sampling-gaps.js';
import { buildTimeAxisSummarySql, buildTimeAxisStepsSql, rawFromTimeAxisSummary } from './time-axis-diagnostics.js';
import { pandasColumnPaths } from './parquet-pandas-metadata.js';
import { serializeStatements } from './serial-statements.js';
import {
    collectWindows, derivativeWindows, doubleLiteral, hashText, mergeWindows, quoteIdent, rowIndexWindow, sinkColumn,
    windowedFromSql,
} from './lazy-tool-sql.js';
import {
    buildTemporalProfileFinalSql,
    buildTemporalProfileTimeStatsSql,
    temporalProfilesFromFinalRows,
} from './temporal-profile-sql.js';

const BUNDLES = {
    mvp: { mainModule: mvpWasmUrl, mainWorker: mvpWorkerUrl },
    eh:  { mainModule: ehWasmUrl,  mainWorker: ehWorkerUrl  },
};

const TIME_HEADER_RE = /^(time|temps|t|datetime|timestamp|horodatage|date|fecha|hora|heure)$/i;
const DUCKDB_DEFAULT_THREADS = 2;
const DUCKDB_DEFAULT_PRESERVE_INSERTION_ORDER = false;
const DUCKDB_PHASE_THREADS = 1;
const DUCKDB_PHASE_PRESERVE_INSERTION_ORDER = true;
const PARQUET_COMPRESSIONS = new Set(['zstd', 'snappy', 'gzip', 'lz4', 'none']);
// A quarter-million rows: 2 MB per column as Float64, large enough that the
// per-chunk overhead of a consumer disappears, small enough that fifty columns
// still fit comfortably in one chunk.
const STREAM_DEFAULT_CHUNK_ROWS = 262144;
// What the sinks of every file may hold together in the engine's memory, unless
// the app sets another limit (the Advanced setting "Results in memory").
export const DEFAULT_SINK_BUDGET_BYTES = 1024 * 1024 * 1024;

// ─── Where the database lives ─────────────────────────────────────────────
//
// In memory, or — where the browser has an Origin Private File System — in a
// file of it (docs/any-size-files.md §10): then DuckDB pages out to disk what
// does not fit in `memory_limit`, so the results of the data tools on a file
// too large to hold (sinks, dataset tables) are held by the disk the browser
// grants instead of by the engine's memory. Everything else is as it was:
// registered files, views and the scans over them do not touch the database
// file.
//
// A file of OPFS is open in one tab at a time. Each tab takes the first of a
// few fixed names it can open (a "slot": the first tab slot 0, a second one
// slot 1, …); a fixed name is what lets a tab that reloads find its results
// again (_prepareDiskDatabase). The objects a closed session left in it are
// dropped when it is opened, but for the results kept for reuse.
export const OPFS_DATABASE_PREFIX = 'omv-db-';
export const OPFS_DATABASE_SLOTS = 6;
// What the engine may hold in memory with its database on disk. Measured
// (docs/any-size-files.md, 4b-1): from 256 MiB the scans and passes run as
// with no limit; the CSV reader needs ~100 MiB. High enough that a full load
// within the app's limits (a temporary table) fits, low enough to leave the
// wasm heap room for what DuckDB does not account for.
export const OPFS_MEMORY_LIMIT_BYTES = 1536 * 1024 * 1024;
// Of the space the browser grants the origin and is not used, the share the
// results may take: the rest is left to everything else the origin keeps.
const OPFS_BUDGET_SHARE = 0.8;
// A probe file of this size that holds tells a disk from storage held in
// memory (a private window; see src/workers/opfs-probe-worker.js).
const OPFS_DISK_PROBE_BYTES = 2 * 1024 * 1024 * 1024;
// How closely the probe narrows the room of storage held in memory: each step
// grows a file that size in that memory, so not finer than it needs to be.
const OPFS_PROBE_PRECISION_BYTES = 16 * 1024 * 1024;

// The results kept from one session to the next (keepResult): their catalog,
// in the database, and what they may take of the disk together.
const KEPT_RESULTS_CATALOG = 'omv_kept_results';
const KEPT_RESULT_PREFIX = 'omv_kept_';
export const KEPT_RESULTS_MAX_BYTES = 4 * 1024 * 1024 * 1024;
const KEPT_RESULTS_QUOTA_SHARE = 0.5;

// The SQL the app writes names its lambda variables from a counter of the
// session (__omv_0, …, __omv_a, … in base 36): the same reading of a file is
// spelled with other names in the next one. Renamed in the order they
// appear, which keeps every binding as it is. (A name with an underscore of
// its own, __omv_w_…, is not one of them, and is left.)
function canonicalLambdaNames(text) {
    const names = new Map();
    return text.replace(/\b__omv_[0-9a-z]+\b/g, (whole) => {
        if (!names.has(whole)) names.set(whole, `__omv_L${names.size}`);
        return names.get(whole);
    });
}

// A SQL string literal: quotes doubled, nothing else touched (DuckDB reads a
// backslash as itself).
function sqlString(value) {
    return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

// What tells a file again from one session to the next: its name, size, date
// and (on the desktop) path, and a digest of its first and last 64 KiB — a
// file rewritten in place with the same size and date is still told apart by
// what it holds. Null when it cannot be told (no digest in this context).
export async function fileFingerprint(file) {
    if (!file || !Number.isFinite(Number(file.size))) return null;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle?.digest || typeof file.slice !== 'function') return null;
    try {
        const size = Number(file.size);
        const span = 64 * 1024;
        const head = await file.slice(0, Math.min(size, span)).arrayBuffer();
        const tail = size > span ? await file.slice(Math.max(span, size - span), size).arrayBuffer() : new ArrayBuffer(0);
        const bytes = new Uint8Array(head.byteLength + tail.byteLength);
        bytes.set(new Uint8Array(head), 0);
        bytes.set(new Uint8Array(tail), head.byteLength);
        const digest = new Uint8Array(await subtle.digest('SHA-256', bytes));
        const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
        return JSON.stringify([file.name || '', size, Number(file.lastModified) || 0, file.localPath || '', hex]);
    } catch (_) {
        return null;
    }
}

// Whether this context may hold a DuckDB database in OPFS: a secure context
// with the directory API. The synchronous access handles DuckDB writes
// through exist only in workers (its own), not here: whether they work is
// told by opening the database (_openDatabase), which falls back to memory.
export function opfsDatabaseAvailable() {
    return typeof navigator !== 'undefined'
        && (typeof isSecureContext === 'undefined' || isSecureContext)
        && typeof navigator.storage?.getDirectory === 'function';
}

// The column of the load's scan that says whether a row has a time (_scanCsvLoad).
const SCAN_TIMED_COLUMN = '"__omv_scan_timed"';

export default class DuckDbSource {
    constructor(structureParser = null) {
        this.structureParser = structureParser || null;
        this._db = null;
        this._conn = null;
        this._initPromise = null;
        this._registered = new Set();
        this._nextTableId = 0;
        this._rangeCache = new Map();
        this._phaseCache = new Map();
        this._heatmapCache = new Map();
        this._temporalProfileCache = new Map();
        this._correlationCache = new Map();
        this._corrCapable = null; // cached "does DuckDB expose corr()" probe
        this._regressionCache = new Map();
        this._regrCapable = null; // cached "does DuckDB expose regr_*()" probe
        this._activeInteractiveQuery = null;
        // The queries in flight that several callers may wait on (_sharedQuery):
        // the promise in a cache → who waits on it, and how to stop it.
        this._sharedQueries = new WeakMap();
        this._connectionQueue = Promise.resolve();
        this._parquetLoaded = false;
        this._parquetPromise = null;
        // Sinks of every file (createSink), and what they may hold together.
        this._nextSinkId = 0;
        this._liveSinks = new Map();
        this.sinkBudgetBytes = DEFAULT_SINK_BUDGET_BYTES;
        // Where the database is to live: 'disk' (OPFS when the browser has
        // it, memory otherwise) or 'memory'. Read when the engine starts (the
        // Advanced setting "Results of the data tools").
        this.storagePreference = 'disk';
        // Where it lives: { kind: 'memory' | 'opfs', path, slot, reason }.
        this.storage = { kind: 'memory', path: null, slot: null, reason: 'notStarted' };
        // Free disk the results may still take, measured before a job
        // (refreshDiskBudget); null until measured.
        this._diskBudgetBytes = null;
        // Whether results are kept from one session to the next (keepResult),
        // with the database on disk (the Advanced setting); the tables that
        // are, and the kept dataset tables a lazy dataset reads now.
        this.keepResults = true;
        this._keptTableNames = new Set();
        this._keptTablesInUse = new Set();
    }

    static isAvailable() {
        return typeof window !== 'undefined'
            && typeof Worker !== 'undefined'
            && typeof WebAssembly !== 'undefined';
    }

    async init() {
        // `_db` is set before the engine is ready: until the bootstrap ends its
        // connection may not be there, and with the database in OPFS the
        // tables a closed session left are still being dropped, by names a
        // file opened meanwhile would take.
        if (this._db && !this._initPromise) return;
        if (!this._initPromise) {
            this._initPromise = this._bootstrap();
        }
        try {
            await this._initPromise;
        } catch (err) {
            // A transient failure — one fetch of the WASM bundle that did not
            // land — used to disable DuckDB for the rest of the session: the
            // rejected promise stayed cached and every later init() rethrew the
            // same stale error, so Parquet loads hard-failed and large CSVs
            // silently fell back to the legacy parser until the page reloaded.
            this._initPromise = null;
            throw err;
        }
    }

    async _bootstrap() {
        const bundle = await duckdb.selectBundle(BUNDLES);
        const worker = new Worker(bundle.mainWorker, { type: 'module' });
        // From here on the worker is ours to clean up: if instantiate/open/connect
        // rejects, nothing else holds a reference and it would sit there running.
        try {
            const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
            const db = new duckdb.AsyncDuckDB(logger, worker);
            await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
            await this._openDatabase(db);
            this._db = db;
            this._conn = serializeStatements(await db.connect());
        } catch (err) {
            this._db = null;
            this._conn = null;
            try { worker.terminate(); } catch (_) { /* already gone */ }
            throw err;
        }
        // Tune for the WASM context: less parallelism means smaller per-thread
        // chunk buffers, and allowing out-of-order operators frees DuckDB from
        // retaining whole pipelines in memory. Crucial for files near the
        // ~3 GB wasm heap ceiling.
        try {
            await this._conn.query(`PRAGMA threads=${DUCKDB_DEFAULT_THREADS}`);
            await this._conn.query(`PRAGMA preserve_insertion_order=${DUCKDB_DEFAULT_PRESERVE_INSERTION_ORDER}`);
        } catch (_) { /* tuning is best-effort */ }
        if (this.storage.kind === 'opfs') await this._prepareDiskDatabase();
    }

    // Open the database: in a slot of OPFS when that is wanted and possible,
    // in memory otherwise. A slot another tab holds refuses to open; so does
    // OPFS where the browser denies it. Then the next slot, then memory.
    async _openDatabase(db) {
        const filesystem = {
            // Desktop local files are registered over HTTP Range. Avoid HEAD/full-read fallbacks:
            // they can trip DuckDB-WASM/XHR limits and accidentally fetch multi-GB files.
            reliableHeadRequests: false,
            allowFullHTTPReads: false,
            forceFullHTTPReads: false,
        };
        let reason = this.storagePreference === 'memory' ? 'memoryChosen' : 'noOpfs';
        if (this.storagePreference !== 'memory' && opfsDatabaseAvailable()) {
            for (let slot = 0; slot < OPFS_DATABASE_SLOTS; slot++) {
                const path = `opfs://${OPFS_DATABASE_PREFIX}${slot}.db`;
                try {
                    await db.open({ path, accessMode: duckdb.DuckDBAccessMode.READ_WRITE, filesystem });
                    this.storage = { kind: 'opfs', path, slot, reason: '' };
                    return;
                } catch (err) {
                    reason = 'opfsRefused';
                    this.storage.lastError = String(err?.message || err).split('\n')[0].slice(0, 200);
                }
            }
        }
        await db.open({ filesystem });
        this.storage = { kind: 'memory', path: null, slot: null, reason, lastError: this.storage.lastError };
    }

    // A database file of OPFS opened again: the tables, views and macros a
    // closed session left are dropped (their names would collide with this
    // session's), but for the results kept for reuse; and the engine's memory
    // is limited so that what does not fit is paged out to the file. Files of
    // other slots no tab holds any more are removed.
    async _prepareDiskDatabase() {
        try {
            await this._conn.query(`SET memory_limit='${Math.round(OPFS_MEMORY_LIMIT_BYTES / 1048576)}MB'`);
        } catch (_) { /* best effort: the engine's default then */ }
        const keep = await this._keptDiskTables();
        const objects = this._arrowRowsToObjects(await this._conn.query(`
            SELECT table_name AS name, table_type AS type FROM information_schema.tables
            WHERE table_schema = 'main' AND table_catalog = current_database()`));
        for (const { name, type } of objects) {
            if (keep.has(name)) continue;
            const kind = String(type).toUpperCase().includes('VIEW') ? 'VIEW' : 'TABLE';
            try { await this._conn.query(`DROP ${kind} IF EXISTS ${quoteIdent(name)}`); } catch (_) { /* best effort */ }
        }
        try { await this._conn.query('CHECKPOINT'); } catch (_) { /* best effort */ }
        await this._removeIdleDiskSlots();
    }

    // The tables of a database opened again that stay: the catalog of the
    // results kept (keepResult) and the tables it lists that are there. A
    // listed table that is gone (the session that wrote it stopped half-way)
    // leaves the catalog.
    async _keptDiskTables() {
        const keep = new Set([KEPT_RESULTS_CATALOG]);
        if (!this.keepResults) return keep;
        try {
            await this._ensureKeptCatalog();
            const listed = this._arrowRowsToObjects(await this._conn.query(`SELECT key, table_name FROM ${KEPT_RESULTS_CATALOG}`));
            const tables = new Set(this._arrowRowsToObjects(await this._conn.query(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main' AND table_catalog = current_database()",
            )).map(row => row.table_name));
            for (const { key, table_name: table } of listed) {
                if (tables.has(table)) {
                    keep.add(table);
                    this._keptTableNames.add(table);
                }
                else await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE key = ${sqlString(key)}`);
            }
        } catch (_) { /* a catalog that cannot be read keeps nothing */ }
        return keep;
    }

    // ─── Results kept from one session to the next ───────────────────────
    //
    // With the database in OPFS a sink outlives the tab: a session restored,
    // a page reloaded or a file opened again finds the result of a job it
    // would otherwise run again. A result is kept under a name of its key —
    // the source file's fingerprint (fileFingerprint), how the file is read,
    // and what the job computed (the caller's part) — and listed in a catalog
    // with what the app needs to adopt it (its rows, its counts). The kept
    // results of every file may take, together, KEPT_RESULTS_MAX_BYTES and
    // half of what the browser grants the origin; past that the ones used
    // least recently go. A file that updates live is not kept for: it is
    // not what it was.

    async _ensureKeptCatalog() {
        await this._conn.query(`CREATE TABLE IF NOT EXISTS ${KEPT_RESULTS_CATALOG} (
            key VARCHAR PRIMARY KEY, table_name VARCHAR, shape VARCHAR,
            record VARCHAR, rows BIGINT, bytes BIGINT, used_at DOUBLE)`);
    }

    // Whether a result of this file can be kept, or found kept.
    canKeepResults(legacyData) {
        const meta = legacyData?._duckdb;
        return this.storage.kind === 'opfs' && this.keepResults !== false
            && !!meta?.fingerprint && !(Number(meta.appendRows) > 0);
    }

    // The key of a result: the file and how it is read, and `part`, what the
    // job computed. The app's version and build go in: a kernel changed by an
    // update must not be served what its predecessor computed.
    keptResultKey(legacyData, part) {
        const meta = legacyData?._duckdb;
        if (!this.canKeepResults(legacyData) || !part) return null;
        return canonicalLambdaNames(JSON.stringify([this.keptResultsVersion || '', meta.fingerprint, meta.readKey || '', part]));
    }

    keptResultTable(key) {
        return `${KEPT_RESULT_PREFIX}${hashText(key)}${hashText(`${key}\u0000`)}`;
    }

    /**
     * The result kept under `key`, adopted as a sink of this file — or null.
     * Returns `{ sink, record }`, `record` what keepResult was given.
     */
    async findKeptResult(legacyData, key) {
        const meta = legacyData?._duckdb;
        if (!key || !this.canKeepResults(legacyData)) return null;
        await this.init();
        return this._withConnectionLock(async () => {
            await this._ensureKeptCatalog();
            const rows = this._arrowRowsToObjects(await this._conn.query(
                `SELECT * FROM ${KEPT_RESULTS_CATALOG} WHERE key = ${sqlString(key)}`));
            const row = rows[0];
            if (!row) return null;
            const table = row.table_name;
            const exists = this._arrowRowsToObjects(await this._conn.query(
                `SELECT COUNT(*)::BIGINT AS n FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ${sqlString(table)}`))[0];
            if (!Number(exists?.n)) {
                await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE key = ${sqlString(key)}`);
                return null;
            }
            await this._conn.query(`UPDATE ${KEPT_RESULTS_CATALOG} SET used_at = ${Date.now()} WHERE key = ${sqlString(key)}`);
            // A sink, or a dataset table about to be adopted (adoptDatasetTable):
            // what its writer left, as it was when kept.
            // Shared by every file that adopts it: counted, so that closing
            // one does not take it from the others (dropSink).
            const live = this._liveSinks.get(table);
            const sink = live || {
                ...JSON.parse(row.shape || '{}'),
                table,
                rows: Number(row.rows) || 0,
                bytes: Number(row.bytes) || 0,
                kept: true,
                refs: 0,
            };
            if (!meta.sinks?.has(table)) sink.refs = (sink.refs || 0) + 1;
            (meta.sinks ||= new Map()).set(table, sink);
            this._liveSinks.set(table, sink);
            this._keptTableNames.add(table);
            return { sink, record: JSON.parse(row.record || '{}') };
        });
    }

    /** List a finished sink as kept under `key`, with `record`; then hold the kept results to their room. */
    async keepResult(legacyData, key, sink, record = {}) {
        if (!key || !sink || !this.canKeepResults(legacyData)) return false;
        await this._withConnectionLock(async () => {
            await this._ensureKeptCatalog();
            const text = sqlString;
            const { table, rows, bytes, kept, refs, ...shape } = sink;
            await this._conn.query(`INSERT OR REPLACE INTO ${KEPT_RESULTS_CATALOG} VALUES (
                ${text(key)}, ${text(table)}, ${text(JSON.stringify(shape))},
                ${text(JSON.stringify(record))}, ${Number(rows) || 0}, ${Number(bytes) || 0}, ${Date.now()})`);
        });
        sink.kept = true;
        sink.refs ||= 1;
        this._keptTableNames.add(sink.table);
        await this._trimKeptResults();
        return true;
    }

    // A kept result about to change (a job continued over it): no longer kept.
    async forgetKeptResult(table) {
        const sink = this._liveSinks.get(table);
        this._keptTableNames.delete(table);
        if (!sink?.kept) return;
        sink.kept = false;
        try {
            await this._withConnectionLock(() => this._conn.query(
                `DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE table_name = ${sqlString(table)}`));
        } catch (_) { /* not listed */ }
    }

    // The kept results no file reads now go, least recently used first, until
    // they all fit their room.
    async _trimKeptResults() {
        const quota = this._diskQuota?.quota;
        const room = Math.min(KEPT_RESULTS_MAX_BYTES, Number.isFinite(quota) ? quota * KEPT_RESULTS_QUOTA_SHARE : KEPT_RESULTS_MAX_BYTES);
        await this._withConnectionLock(async () => {
            const rows = this._arrowRowsToObjects(await this._conn.query(
                `SELECT key, table_name, bytes FROM ${KEPT_RESULTS_CATALOG} ORDER BY used_at ASC`));
            let total = rows.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0);
            for (const row of rows) {
                if (total <= room) break;
                if (this._liveSinks.has(row.table_name) || this._keptTablesInUse?.has(row.table_name)) continue;
                await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(row.table_name)}`);
                this._keptTableNames.delete(row.table_name);
                await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE key = ${sqlString(row.key)}`);
                total -= Number(row.bytes) || 0;
            }
        });
    }

    /** What the kept results take: `{ count, bytes }` (Settings). */
    async keptResultsSize() {
        if (this.storage.kind !== 'opfs') return { count: 0, bytes: 0 };
        try {
            return await this._withConnectionLock(async () => {
                await this._ensureKeptCatalog();
                const row = this._arrowRowsToObjects(await this._conn.query(
                    `SELECT COUNT(*)::BIGINT AS n, COALESCE(SUM(bytes), 0)::BIGINT AS b FROM ${KEPT_RESULTS_CATALOG}`))[0];
                return { count: Number(row?.n) || 0, bytes: Number(row?.b) || 0 };
            });
        } catch (_) {
            return { count: 0, bytes: 0 };
        }
    }

    /** Delete every kept result no file reads now; the ones read stop being kept. */
    async clearKeptResults() {
        if (this.storage.kind !== 'opfs') return;
        await this._withConnectionLock(async () => {
            await this._ensureKeptCatalog();
            const rows = this._arrowRowsToObjects(await this._conn.query(`SELECT key, table_name FROM ${KEPT_RESULTS_CATALOG}`));
            for (const row of rows) {
                const live = this._liveSinks.get(row.table_name);
                this._keptTableNames.delete(row.table_name);
                if (live) live.kept = false;
                else if (this._keptTablesInUse?.has(row.table_name)) this._keptTablesInUse.delete(row.table_name);
                else await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(row.table_name)}`);
                await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE key = ${sqlString(row.key)}`);
            }
            try { await this._conn.query('CHECKPOINT'); } catch (_) { /* best effort */ }
        });
    }

    async _removeIdleDiskSlots() {
        try {
            const root = await navigator.storage.getDirectory();
            const own = this.storage.path?.replace(/^opfs:\/\//, '');
            for (let slot = 0; slot < OPFS_DATABASE_SLOTS; slot++) {
                const name = `${OPFS_DATABASE_PREFIX}${slot}.db`;
                if (name === own) continue;
                for (const file of [name, `${name}.wal`]) {
                    // Refused while a live tab holds it: that is the tab's.
                    try { await root.removeEntry(file); } catch (_) { /* held, or not there */ }
                }
            }
        } catch (_) { /* best effort */ }
    }

    /**
     * Measure what the results may still take on disk, with the database in
     * OPFS: a share of what the browser grants the origin and is not used.
     * Called before a job; sinkBudget() then holds the job to it.
     */
    async refreshDiskBudget() {
        if (this.storage.kind !== 'opfs') return null;
        try {
            const { quota, usage } = await navigator.storage.estimate();
            if (Number.isFinite(quota) && Number.isFinite(usage)) {
                // What the storage really takes, which a private window
                // holds in memory, below the quota it reports (_opfsRoom).
                const free = Math.max(0, quota - usage);
                const room = await this._opfsRoom(free);
                this._diskBudgetBytes = Math.min(free, room) * OPFS_BUDGET_SHARE;
                this._diskQuota = { quota, usage, room };
            }
        } catch (_) {
            this._diskBudgetBytes = null;
        }
        return this._diskBudgetBytes;
    }

    // The room the origin's storage really has, up to `free` bytes, asked of
    // a worker that grows a probe file (src/workers/opfs-probe-worker.js).
    // Storage that held OPFS_DISK_PROBE_BYTES once is a disk: it is not asked
    // again, and the quota is what it gives. Anything that cannot be asked
    // (no worker, a probe that fails or takes too long) leaves the quota.
    async _opfsRoom(free) {
        if (this._opfsOnDisk || !(free > 0)) return free;
        if (typeof Worker === 'undefined') return free;
        const max = Math.min(free, OPFS_DISK_PROBE_BYTES);
        let worker = null;
        try {
            worker = new Worker(new URL('../workers/opfs-probe-worker.js', import.meta.url), { type: 'module' });
            const answer = await new Promise((resolve) => {
                const timer = setTimeout(() => resolve(null), 30000);
                worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
                worker.onerror = () => { clearTimeout(timer); resolve(null); };
                worker.postMessage({ max, precision: this.opfsProbePrecisionBytes || OPFS_PROBE_PRECISION_BYTES });
            });
            if (!answer || !Number.isFinite(answer.room)) return free;
            if (answer.room >= max && max >= OPFS_DISK_PROBE_BYTES) {
                this._opfsOnDisk = true;
                return free;
            }
            return answer.room >= max ? free : answer.room;
        } catch (_) {
            return free;
        } finally {
            try { worker?.terminate(); } catch (_) { /* gone */ }
        }
    }

    // What the app shows of where the results are kept (Settings).
    storageInfo() {
        return {
            kind: this.storage.kind,
            slot: this.storage.slot,
            reason: this.storage.reason,
            quota: this._diskQuota?.quota ?? null,
            usage: this._diskQuota?.usage ?? null,
        };
    }

    /**
     * Make sure the Parquet reader is loaded, from the copy the app ships when
     * there is one. Everything that reads or writes Parquet calls this first.
     *
     * Three tries, in order: the app's own copy (listed in its manifest), then
     * DuckDB's public download, then a typed error the load dialog explains in
     * the user's language. A failed attempt leaves the engine usable (CSV keeps
     * working) and is not remembered, so the next Parquet file tries again.
     */
    async ensureParquet() {
        if (this._parquetLoaded) return;
        if (!this._parquetPromise) {
            this._parquetPromise = this._loadParquet()
                .then(() => { this._parquetLoaded = true; })
                .finally(() => { this._parquetPromise = null; });
        }
        await this._parquetPromise;
    }

    async _loadParquet() {
        await this.init();
        const failures = [];
        const local = await this._localExtensionRepository('parquet');
        if (local) {
            try {
                await this._loadExtensionFrom('parquet', local);
                return;
            } catch (err) {
                failures.push(err);
            }
        }
        try {
            await this._loadExtensionFrom('parquet', null);
            return;
        } catch (err) {
            failures.push(err);
        }
        throw parquetUnavailableError(failures);
    }

    // `repository` null means DuckDB's default one. The setting is global to
    // the engine, so it is pointed at the app's copy only for this LOAD and put
    // back right after: anything else the engine loads on its own later still
    // comes from where it always did.
    async _loadExtensionFrom(name, repository) {
        return this._withConnectionLock(async () => {
            if (!repository) {
                await this._conn.query(`LOAD ${name}`);
                return;
            }
            await this._conn.query(`SET custom_extension_repository = '${repository.replace(/'/g, "''")}'`);
            try {
                await this._conn.query(`LOAD ${name}`);
            } finally {
                try { await this._conn.query('RESET custom_extension_repository'); } catch (_) { /* best effort */ }
            }
        });
    }

    // The app's own copy of a module, as a repository URL, or null when this
    // build does not ship it (no manifest, an older one, or a dev server that
    // answers with the app's page instead).
    async _localExtensionRepository(name) {
        const baseUrl = globalThis.document?.baseURI || globalThis.location?.href || '';
        if (!baseUrl || typeof fetch !== 'function') return null;
        let manifest = null;
        try {
            const response = await fetch(new URL(`${DUCKDB_EXTENSIONS_DIR}/${DUCKDB_EXTENSIONS_MANIFEST}`, baseUrl).href);
            if (response.ok) manifest = await response.json();
        } catch (_) {
            return null;
        }
        if (!manifest) return null;
        let version = '';
        let platform = '';
        try {
            const versionRows = (await this.query('SELECT version() AS v')).toArray();
            version = String(versionRows[0]?.v ?? '');
            const platformRows = (await this.query('PRAGMA platform')).toArray();
            platform = String(platformRows[0]?.platform ?? '');
        } catch (_) {
            return null;
        }
        return localExtensionRepository(manifest, { version, platform, name, baseUrl });
    }

    async registerFile(name, file) {
        await this.init();
        if (this._registered.has(name)) {
            try { await this._db.dropFile(name); } catch (_) { /* ignore */ }
            this._registered.delete(name);
        }
        await registerDuckDbFile(this._db, duckdb, name, file);
        this._registered.add(name);
    }

    async unregisterFile(name) {
        if (!this._registered.has(name)) return;
        try { await this._db.dropFile(name); } catch (_) { /* ignore */ }
        this._registered.delete(name);
    }

    async query(sql) {
        await this.init();
        return this._withConnectionLock(() => this._conn.query(sql));
    }

    /**
     * Parse a CSV File into the legacy {variables, metadata, tree} shape.
     *
     * Modes:
     *   - eager (default): pull all data into Float64Array columns; drop the
     *     DuckDB table and unregister the file when done. No lazy queries.
     *   - lazy: keep the DuckDB temp table + registered file alive. Materialize
     *     only a downsampled overview (`overviewPoints` per column) into the
     *     legacy structure for initial render. Attach `data._duckdb` so the
     *     viewport handler can ask for high-resolution range slices later.
     *
     * Returns null if DuckDB cannot read the file; the caller should fall back.
     */
    async parseCsvFile(file, displayName = file.name, opts = {}) {
        return this._parseFile(file, displayName, { ...opts, format: 'csv' });
    }

    /**
     * Parse a Parquet File. Always uses VIEW + lazy queries — Parquet's
     * columnar layout + projection/predicate pushdown makes every step
     * cheaper than the CSV path. Use this for GB-scale workflows.
     */
    async parseParquetFile(file, displayName = file.name, opts = {}) {
        await this.ensureParquet();
        return this._parseFile(file, displayName, { ...opts, format: 'parquet' });
    }

    /**
     * CSV bytes in, Parquet bytes out, entirely inside the browser.
     *
     * The desktop build converts through native DuckDB over IPC because it has
     * a real path to read and write. Nothing about writing Parquet actually
     * needs that: DuckDB-WASM can register a buffer as a virtual file, COPY it
     * out, and hand back the result. This is what lets a spreadsheet be
     * converted in the browser too, where a file path does not exist at all —
     * the sheet only ever exists as CSV text in memory.
     *
     * Reuses _csvReadExpr, so a profile the user confirmed produces the same
     * SQL here as everywhere else and the two builds cannot disagree about
     * what the data meant.
     *
     * @param {ArrayBuffer|Uint8Array} bytes
     * @returns {Promise<Uint8Array>} the Parquet file
     */
    async convertCsvBufferToParquet(bytes, { csvProfile = null, compression = 'zstd', signal = null } = {}) {
        // A copy, always. registerFileBuffer TRANSFERS the buffer to the DuckDB
        // worker, which leaves the caller holding a detached array — and the
        // caller here is a spreadsheet entry whose CSV text is cached and reused
        // (to re-open the sheet, or to convert it a second time). Detaching that
        // cache turns the next use into an unexplainable failure.
        const payload = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
        return this._convertToParquet(
            (name) => this._db.registerFileBuffer(name, payload),
            { csvProfile, compression, extension: 'csv', signal },
        );
    }

    /**
     * The same conversion for a File the browser holds, without reading it into
     * memory first: DuckDB reads the handle in slices, so a 500 MB CSV is
     * converted without ever existing as one 500 MB buffer.
     *
     * @param {File} file
     * @returns {Promise<Uint8Array>} the Parquet file
     */
    async convertCsvFileToParquet(file, { csvProfile = null, compression = 'zstd', signal = null } = {}) {
        return this._convertToParquet(
            (name) => this.registerFile(name, file),
            { csvProfile, compression, extension: 'csv', signal },
        );
    }

    async _convertToParquet(registerInput, { csvProfile, compression, extension, signal = null }) {
        await this.init();
        // Before the input is registered: a missing Parquet writer is found out
        // in a second, not after the CSV has been scanned.
        await this.ensureParquet();
        // Unique per call: a failed conversion must not leave a name behind
        // that the next one would silently read instead of its own input.
        const stamp = `${Date.now()}_${++this._nextTableId}`;
        const inputName = `omv_conv_${stamp}.${extension}`;
        const outputName = `omv_conv_${stamp}.parquet`;

        const state = { cancelled: false };
        // The interrupt itself is _interactiveQuery's job — see the COPY below.
        // This only records that it happened, so the steps around the query
        // stop as well.
        const onAbort = () => { state.cancelled = true; };
        if (signal) {
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
        }

        await registerInput(inputName);
        try {
            if (state.cancelled) throw conversionCancelled();
            const readExpr = this._csvReadExpr(inputName, csvProfile);
            const select = await this._conversionSelectSql(readExpr, csvProfile);
            if (state.cancelled) throw conversionCancelled();
            // Compression reaches SQL unquoted, so it is not enough for it to
            // look like an identifier — it has to be one of the codecs DuckDB
            // writes. Same list as parquetCompression() in csv-to-parquet-core.js,
            // repeated rather than imported: that module is Node-only (fs, the
            // native duckdb) and is packaged as a single named file.
            const requested = String(compression ?? '').trim().toLowerCase();
            const named = PARQUET_COMPRESSIONS.has(requested) ? requested : 'zstd';
            // DuckDB spells "no compression" uncompressed; the Node converter
            // expresses the same choice by omitting the option.
            const safeCompression = named === 'none' ? 'uncompressed' : named;
            // Sent, not queried. conn.query() blocks until DuckDB is done and
            // cancelSent() has nothing to act on, so the Cancel button fired an
            // interrupt at a query that was not interruptible — it sat on
            // "Cancelling…" until the COPY finished on its own. _interactiveQuery
            // sends it as a stream, which is what makes the interrupt land, and
            // is the same path every other long query in the app already uses.
            try {
                await this._interactiveQuery(
                    `COPY (${select}) TO '${outputName}' (FORMAT PARQUET, COMPRESSION ${safeCompression})`,
                    { signal },
                );
            } catch (err) {
                if (state.cancelled || signal?.aborted || err?.name === 'AbortError') throw conversionCancelled();
                throw err;
            }
            // A cancelled COPY may still have finished. Reading the result back
            // would hand the user a file they asked us not to make.
            if (state.cancelled) throw conversionCancelled();
            return await this._db.copyFileToBuffer(outputName);
        } finally {
            signal?.removeEventListener?.('abort', onAbort);
            for (const name of [inputName, outputName]) {
                try { await this._db.dropFile(name); } catch (_) { /* already gone */ }
            }
        }
    }

    /**
     * The body of the COPY that writes the Parquet.
     *
     * This is the part that makes the output usable, and it is not optional.
     * _csvReadExpr deliberately reads every column as VARCHAR — the profile
     * carries the real type in `type` and the read type in `readType`, because
     * a number written as "1,5" only becomes a number after the decimal mark is
     * fixed. The loader never sees raw columns: it always wraps them in
     * _projectionSql, which casts each column to its real type, builds the time
     * column, and drops the ones the user unticked in the parsing preview.
     *
     * Writing `SELECT *` here skipped all of that, so the Parquet came out with
     * every series typed String — nothing could be plotted — and with every
     * column present regardless of what the preview had selected.
     *
     * No ORDER BY, unlike the desktop converter: sorting the whole dataset is a
     * blocking in-memory sort, and this runs inside a 4 GB WebAssembly heap on
     * exactly the files that are too big for it. The app orders by time when it
     * reads, so the Parquet does not have to arrive sorted.
     */
    async _conversionSelectSql(readExpr, csvProfile = null) {
        const schema = this._arrowRowsToObjects(await this.query(`DESCRIBE SELECT * FROM ${readExpr}`));
        const columnNames = schema.map(s => s.column_name);
        const columnTypes = schema.map(s => String(s.column_type || '').toUpperCase());

        const filterWhere = this._csvRowFilterSql(csvProfile);
        const raw = `SELECT * FROM ${readExpr}${filterWhere ? ` WHERE ${filterWhere}` : ''}`;

        const timeInfo = this._timeInfoFromProfile(columnNames, columnTypes, csvProfile)
            || this._timeInfoFromDuckDbSchema(columnNames, columnTypes);
        if (!timeInfo) {
            // No time column to be found. Refusing would be worse than writing
            // a Parquet the app can still open: the types and the column
            // selection are what the user asked for either way.
            return `SELECT ${this._conversionColumnsSql(columnNames, csvProfile)} FROM (${raw})`;
        }
        const projection = this._projectionSql(columnNames, timeInfo, csvProfile);
        // __omv_time is this application's internal name for the time column,
        // and it has no business being in a file the user keeps. The name the
        // CSV used is the one they will look for.
        const timeName = this._conversionTimeColumnName(timeInfo, columnNames, csvProfile);
        return `SELECT ${this._conversionTimeSql(timeInfo)} AS ${this._quoteIdent(timeName)}, * EXCLUDE ("__omv_time")`
            + ` FROM (SELECT ${projection} FROM (${raw})) WHERE "__omv_time" IS NOT NULL`;
    }

    _conversionTimeSql(timeInfo, expression = '"__omv_time"') {
        return csvTimeOutputSql(timeInfo, expression);
    }

    _conversionTimeColumnName(timeInfo, columnNames, csvProfile = null) {
        return csvTimeColumnName(csvProfile, timeInfo, columnNames);
    }

    _conversionColumnsSql(columnNames, csvProfile = null) {
        const specsByName = new Map(csvColumnSpecs(csvProfile).map(spec => [spec.name, spec]));
        const columns = csvKeptColumns(csvProfile, null, columnNames)
            .map(name => csvProjectionColumnSql(name, specsByName.get(name), csvProfile));
        return columns.join(', ') || '*';
    }

    async _parseFile(file, displayName, opts) {
        const { lazy = false, overviewPoints = 10000, format = 'csv', csvProfile = null, signal = null } = opts;
        await this.init();
        if (signal?.aborted) throw this._queryAbortError();
        const id = ++this._nextTableId;
        const handle = `omv_${id}_${displayName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
        const tableName = `omv_t_${id}`;
        await this.registerFile(handle, file);
        let result = null;
        try {
            result = await this._loadIntoLegacy(handle, tableName, { lazy, overviewPoints, format, csvProfile, signal });
            // What tells this file again in another session, for the results
            // kept with the database on disk (keepResult).
            if (lazy && result?._duckdb && this.storage.kind === 'opfs' && this.keepResults !== false) {
                const meta = result._duckdb;
                meta.fingerprint = await fileFingerprint(file);
                meta.readKey = JSON.stringify([format, meta.csvProfile || null, meta.projectionSql || '', meta.readWhere || '', meta.timeExprSql || '', !!meta.generatedTime]);
            }
        } catch (err) {
            try { await this._conn.query(`DROP TABLE IF EXISTS ${tableName}`); } catch (_) { /* ignore */ }
            try { await this._conn.query(`DROP VIEW IF EXISTS ${tableName}`); } catch (_) { /* ignore */ }
            await this.unregisterFile(handle);
            throw err;
        }
        if (!lazy) {
            try { await this._conn.query(`DROP TABLE IF EXISTS ${tableName}`); } catch (_) { /* ignore */ }
            try { await this._conn.query(`DROP VIEW IF EXISTS ${tableName}`); } catch (_) { /* ignore */ }
            await this.unregisterFile(handle);
        }
        return result;
    }

    /**
     * Release a lazy file: drop its DuckDB table/view and unregister the
     * file handle. Safe to call on eager-mode data (no-op) and idempotent.
     */
    async release(legacyData) {
        const meta = legacyData?._duckdb;
        if (!meta) return;
        for (const table of [...(meta.sinks?.keys() || [])]) await this.dropSink(legacyData, table);
        this.leaveRowAxis(legacyData);
        const objects = [
            meta.rowAxisViewName,
            meta.combinedViewName,
            meta.appendTableName,
            meta.baseTableName,
            meta.tableName,
        ].filter(Boolean);
        for (const name of [...new Set(objects)]) {
            // A kept dataset table stays for the next session that asks.
            if (this._keptTableNames.has(name)) {
                this._keptTablesInUse.delete(name);
                continue;
            }
            try { await this._conn.query(`DROP TABLE IF EXISTS ${name}`); } catch (_) { /* ignore */ }
            try { await this._conn.query(`DROP VIEW IF EXISTS ${name}`); } catch (_) { /* ignore */ }
        }
        for (const handle of [...new Set(meta.deltaHandles || [])]) {
            await this.unregisterFile(handle);
        }
        await this.unregisterFile(meta.handle);
        this._clearRangeCacheForTable(meta.tableName);
        this._clearRangeCacheForTable(meta.combinedViewName);
        this._clearRangeCacheForTable(meta.baseTableName);
        delete legacyData._duckdb;
    }

    async appendCsvDelta(legacyData, csvProfile, text, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('appendCsvDelta: data is not DuckDB-backed');
        if (!csvProfile) throw new Error('appendCsvDelta: missing CSV profile');
        await this.init();
        // Rows are appended to the file as read, with its time column: out of
        // row mode first (the app enters it again, over the grown file).
        this.leaveRowAxis(legacyData);

        const id = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const deltaHandle = `${meta.baseTableName || meta.tableName}_delta_${id}.csv`;
        const deltaView = `${meta.baseTableName || meta.tableName}_delta_${id}`;
        const deltaText = String(text || '').endsWith('\n') ? String(text || '') : `${text || ''}\n`;
        const deltaFile = typeof File !== 'undefined'
            ? new File([deltaText], deltaHandle, { type: 'text/csv' })
            : new Blob([deltaText], { type: 'text/csv' });
        const escapedHandle = deltaHandle.replace(/'/g, "''");
        const readExpr = this._csvReadExpr(escapedHandle, csvProfile, { skip: 0 });
        const validWhere = this._andSql([
            this._csvRowFilterSql(csvProfile),
            meta.generatedTime ? 'TRUE' : `${meta.timeExprSql} IS NOT NULL`,
        ]);
        const expectedRows = options.expectedRows == null ? NaN : Number(options.expectedRows);

        return this._withConnectionLock(async () => {
            await this._ensureAppendTable(meta, csvProfile);
            const generatedBaseRows = meta.generatedTime
                ? await this._currentDuckDbRowCount(meta)
                : 0;
            await this.registerFile(deltaHandle, deltaFile);
            meta.deltaHandles = [...(meta.deltaHandles || []), deltaHandle];
            try {
                await this._conn.query(`CREATE OR REPLACE TEMP VIEW ${deltaView} AS SELECT * FROM ${readExpr}`);
                const countResult = meta.generatedTime
                    ? await this._conn.query(`SELECT COUNT(*)::BIGINT AS n FROM ${deltaView} WHERE ${validWhere}`)
                    : await this._conn.query(`
                        SELECT
                            COUNT(*)::BIGINT AS n,
                            COUNT(DISTINCT ${meta.timeExprSql})::BIGINT AS distinct_n,
                            MIN(${meta.timeExprSql})::DOUBLE AS tmin,
                            MAX(${meta.timeExprSql})::DOUBLE AS tmax
                        FROM ${deltaView}
                        WHERE ${validWhere}
                    `);
                const rows = Number(countResult.getChild('n')?.get(0) ?? 0);
                const distinctRows = meta.generatedTime ? rows : Number(countResult.getChild('distinct_n')?.get(0) ?? 0);
                const minTime = meta.generatedTime ? generatedBaseRows : Number(countResult.getChild('tmin')?.get(0));
                const maxTime = meta.generatedTime ? generatedBaseRows + rows - 1 : Number(countResult.getChild('tmax')?.get(0));
                if (Number.isFinite(expectedRows) && rows !== expectedRows) {
                    throw new Error(`DuckDB accepted ${rows} appended rows; expected ${expectedRows}.`);
                }
                if (rows <= 0) {
                    if (csvProfile?.rowFilter?.enabled) {
                        return {
                            rows: 0,
                            timeStart: null,
                            timeEnd: null,
                            columns: { timeValues: [], variables: new Map() },
                        };
                    }
                    throw new Error('DuckDB did not find valid time values in appended rows.');
                }
                if (distinctRows !== rows) {
                    throw new Error('Appended rows contain duplicate time values.');
                }
                if (Number.isFinite(Number(options.lastTime)) && Number.isFinite(minTime) && minTime <= Number(options.lastTime)) {
                    throw new Error('Appended time values must be strictly greater than the previous file time.');
                }
                const limitError = duckDbAppendGrowthLimitError({
                    appendRows: (Number(meta.appendRows) || 0) + rows,
                    appendBytes: (Number(meta.appendBytes) || 0) + deltaText.length,
                }, options.limits);
                if (limitError) throw limitError;

                const projectionSql = meta.generatedTime
                    ? this._generatedIndexProjectionSql(meta.rawColumnNames || [], generatedBaseRows, csvProfile)
                    : meta.projectionSql;
                const projected = await this._conn.query(`
                    SELECT ${projectionSql}
                    FROM ${deltaView}
                    WHERE ${validWhere}
                    ORDER BY "__omv_time" ASC NULLS LAST
                `);
                await this._conn.query(`INSERT INTO ${meta.appendTableName} SELECT * FROM ${deltaView} WHERE ${validWhere}`);

                meta.appendRows = (Number(meta.appendRows) || 0) + rows;
                meta.appendBytes = (Number(meta.appendBytes) || 0) + deltaText.length;
                if (meta.generatedTime) meta.totalRows = generatedBaseRows + rows;
                else if (Number.isFinite(Number(meta.totalRows))) meta.totalRows = Number(meta.totalRows) + rows;
                meta.overviewPoints = Math.max(Number(meta.overviewPoints) || 0, legacyData?.variables?.[legacyData?.metadata?.timeName]?.data?.length || 0);
                this._clearRangeCacheForTable(meta.tableName);
                return {
                    rows,
                    timeStart: minTime,
                    timeEnd: maxTime,
                    columns: this._projectedDeltaColumns(legacyData, projected),
                };
            } finally {
                try { await this._conn.query(`DROP VIEW IF EXISTS ${deltaView}`); } catch (_) { /* ignore */ }
                await this.unregisterFile(deltaHandle);
                meta.deltaHandles = (meta.deltaHandles || []).filter(handle => handle !== deltaHandle);
            }
        });
    }

    /**
     * Fetch a viewport-bounded slice of one variable.
     *
     * Returns `{x: Float64Array, y: Float64Array}` with at most `maxPoints`
     * samples between `[t0, t1]`. Uses server-side time-bucket aggregation
     * (`GROUP BY bucket`) so the data transferred over the wire is
     * O(maxPoints) regardless of how many rows the visible range contains.
     */
    async getColumnRange(legacyData, varName, t0, t1, maxPoints = 4000) {
        const result = await this.getColumnsRange(legacyData, [varName], t0, t1, maxPoints);
        return {
            x: result.x,
            y: result.yByVar.get(varName) || new Float64Array(0),
        };
    }

    /**
     * Row mode: a file with a time column of its own, shown against its row
     * number, is read as a file with no time column — its axis the number of
     * each row that has a time, counted in the file's order, as an in-memory
     * file numbers it. Every query then names rows (the overview, a zoom, a
     * cursor's window, an analysis' range), exactly, however the time steps.
     *
     * Entering reads the overview again, numbered, and swaps it in with the
     * file's description in one step (nothing on screen sees half of it);
     * leaving (leaveRowAxis) puts the time column's back. Returns whether it
     * entered.
     * Not for a file with no time column (it is in row mode from the start).
     */
    async enterRowAxis(legacyData, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) return false;
        if (meta.rowAxis || meta.generatedTime) return false;
        const realTime = this.timeValueSql(legacyData);
        const timeName = legacyData.metadata?.timeName;
        const timeVar = timeName ? legacyData.variables?.[timeName] : null;
        if (!realTime || !timeVar) return false;
        const tableName = meta.tableName;
        // The rows with a time. Most files have no row without one: then the
        // file itself, with no filter that would read every row's time again
        // on every query.
        const counted = await this._interactiveQuery(
            `SELECT COUNT(*)::BIGINT AS total, COUNT(${realTime})::BIGINT AS n FROM ${tableName}`, { signal });
        const rows = Number(counted.getChild('n')?.get(0));
        const filtered = rows !== Number(counted.getChild('total')?.get(0));
        // A view of its own even unfiltered (DuckDB reads through it at no
        // cost): its name keeps the queries cached in row mode apart from the
        // same numbers asked on the time axis.
        const view = `${meta.baseTableName || tableName}_rows`;
        await this._conn.query(`CREATE OR REPLACE VIEW ${view} AS SELECT * FROM ${tableName}${filtered ? ` WHERE (${realTime}) IS NOT NULL` : ''}`);
        meta.rowAxisViewName = view;
        // The file changed under the query (a live update, a reload): leave it.
        if (legacyData._duckdb !== meta || meta.tableName !== tableName || meta.rowAxis) return false;
        if (!Number.isFinite(rows) || rows <= 0) return false;
        const rowMeta = {
            tableName: view,
            timeExprSql: '(ROW_NUMBER() OVER () - 1)::DOUBLE',
            generatedTime: true,
            totalRows: rows,
        };
        const names = this._overviewVariableNames(legacyData);
        const target = Math.max(2, Math.round(Number(meta.overviewPoints) || timeVar.data?.length || 10000));
        const overview = names.length
            ? await this.getColumnsRange({
                ...legacyData,
                metadata: { ...legacyData.metadata, timeStart: 0, timeEnd: rows - 1 },
                _duckdb: { ...meta, ...rowMeta },
            }, names, 0, rows - 1, target)
            : null;
        if (legacyData._duckdb !== meta || meta.tableName !== tableName || meta.rowAxis) return false;
        meta.rowAxis = {
            view,
            filtered,
            realTime,
            tableName,
            timeExprSql: meta.timeExprSql,
            generatedTime: meta.generatedTime,
            totalRows: meta.totalRows,
            timeStart: legacyData.metadata.timeStart,
            timeEnd: legacyData.metadata.timeEnd,
            numTimesteps: legacyData.metadata.numTimesteps,
            data: new Map([[timeName, timeVar.data], ...names.map(name => [name, legacyData.variables[name].data])]),
        };
        Object.assign(meta, rowMeta);
        legacyData.metadata.timeStart = 0;
        legacyData.metadata.timeEnd = rows - 1;
        if (overview) {
            timeVar.data = overview.x;
            for (const name of names) {
                const values = overview.yByVar?.get(name);
                if (values) legacyData.variables[name].data = values;
            }
        }
        return true;
    }

    // Put the time column's description and overview back (synchronous: the
    // caller redraws right after). Returns whether the file was in row mode.
    leaveRowAxis(legacyData) {
        const meta = legacyData?._duckdb;
        const saved = meta?.rowAxis;
        if (!saved) return false;
        this._clearRangeCacheForTable(meta.tableName);
        meta.tableName = saved.tableName;
        meta.timeExprSql = saved.timeExprSql;
        meta.generatedTime = saved.generatedTime;
        meta.totalRows = saved.totalRows;
        legacyData.metadata.timeStart = saved.timeStart;
        legacyData.metadata.timeEnd = saved.timeEnd;
        legacyData.metadata.numTimesteps = saved.numTimesteps;
        for (const [name, data] of saved.data) {
            if (legacyData.variables?.[name]) legacyData.variables[name].data = data;
        }
        meta.rowAxis = null;
        // The view stays (a query of the row mode may still be reading it):
        // entering again replaces it, and release drops it.
        return true;
    }

    /**
     * In row mode, the rows a time range covers: the first row whose time is
     * at or after the start, and the last whose time is at or before the end
     * (a view kept across the switch to the row number). Null out of row mode.
     */
    async rowRangeForTimes(legacyData, range, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        const saved = meta?.rowAxis;
        let [lo, hi] = (range || []).map(Number);
        if (!saved || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        if (lo > hi) [lo, hi] = [hi, lo];
        const result = await this._interactiveQuery(`
            SELECT COUNT(*) FILTER (WHERE t < ${this._numericLiteral(lo)})::BIGINT AS a,
                   COUNT(*) FILTER (WHERE t <= ${this._numericLiteral(hi)})::BIGINT AS b
            FROM (SELECT (${saved.realTime})::DOUBLE AS t FROM ${saved.view})
        `, { signal });
        const a = Number(result.getChild('a')?.get(0));
        const b = Number(result.getChild('b')?.get(0)) - 1;
        if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
        return [a, Math.max(a, b)];
    }

    /**
     * Out of row mode, the times of two rows (numbered as row mode numbers
     * them: the rows with a time, in the file's order), clamped to the file:
     * a view kept across the switch back to the file's time.
     */
    async timeRangeForRows(legacyData, rows, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        const realTime = this.timeValueSql(legacyData);
        let [lo, hi] = (rows || []).map(Number);
        if (!meta || meta.rowAxis || !realTime || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        if (lo > hi) [lo, hi] = [hi, lo];
        const first = Math.max(0, Math.floor(lo));
        const last = Math.max(first, Math.ceil(hi));
        const result = await this._interactiveQuery(`
            SELECT MAX(t) FILTER (WHERE rn = ${first})::DOUBLE AS a,
                   MAX(t) FILTER (WHERE rn = ${last})::DOUBLE AS b,
                   arg_max(t, rn)::DOUBLE AS tail
            FROM (
                SELECT ROW_NUMBER() OVER () - 1 AS rn, (${realTime})::DOUBLE AS t
                FROM ${meta.tableName} WHERE (${realTime}) IS NOT NULL
            )
        `, { signal });
        const read = (name) => {
            const value = result.getChild(name)?.get(0);
            return value == null ? NaN : Number(value);
        };
        // Past the last row: the last row's time.
        const tail = read('tail');
        const a = Number.isFinite(read('a')) ? read('a') : tail;
        const b = Number.isFinite(read('b')) ? read('b') : tail;
        return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
    }

    // The variables an overview holds that the file can give again: numeric,
    // with SQL of their own.
    _overviewVariableNames(legacyData) {
        return Object.entries(legacyData.variables || {})
            .filter(([, variable]) => {
                if (!variable || variable.kind === 'abscissa' || variable.kind === 'parameter') return false;
                if (variable.dataType === 'string' || variable.dataType === 'boolean') return false;
                return this.hasSqlValue(variable);
            })
            .map(([name]) => name);
    }

    /**
     * Fetch viewport-bounded slices for multiple variables from the same file
     * in one DuckDB scan. This is critical for overlaid traces: four traces
     * should not trigger four independent Parquet/CSV range scans.
     */
    /**
     * `options.rows`: when the window holds few enough rows to be drawn one by
     * one (at most ~1.2 × `maxPoints`), return the rows themselves instead of
     * min/max buckets, and say so with `exactRows: true`. The Samples marks
     * need it: a dot is a row of the file, and a bucket is not. Without it the
     * rows are only returned when the row count of the window can be
     * estimated beforehand — which a CSV read as a view never allows (its
     * rows are not counted).
     */
    async getColumnsRange(legacyData, varNames, t0, t1, maxPoints = 4000, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getColumnsRange: data is not DuckDB-backed (eager mode)');
        const wantRows = !!options?.rows;
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable)
            .sort((a, b) => String(a.varName).localeCompare(String(b.varName)));
        if (!requested.length) {
            return { x: new Float64Array(0), yByVar: new Map() };
        }
        const baseKey = this._rangeCacheKey(meta, requested, t0, t1, maxPoints);
        const cacheKey = baseKey && wantRows ? `${baseKey}\u001erows` : baseKey;
        const cached = cacheKey ? this._rangeCache.get(cacheKey) : null;
        if (cached) {
            if (cached instanceof Promise) return cached;
            return { ...cached, _perf: { ...(cached._perf || {}), cacheHit: true } };
        }

        const promise = this._queryColumnsRange(legacyData, meta, requested, t0, t1, maxPoints, { rows: wantRows });
        if (cacheKey) this._rememberRangeCache(cacheKey, promise);
        try {
            const result = await promise;
            if (cacheKey) this._rangeCache.set(cacheKey, result);
            return result;
        } catch (err) {
            if (cacheKey) this._rangeCache.delete(cacheKey);
            throw err;
        }
    }

    /**
     * Fetch exact source samples for algorithms such as FFT that must not use
     * the overview or server-side aggregation. The caller gets up to
     * `maxRows + 1` rows; `truncated` tells the UI to reject the request before
     * running an expensive calculation on an oversized selection.
     */
    async getRawColumnsRange(legacyData, varNames, t0, t1, maxRows = 500000, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getRawColumnsRange: data is not DuckDB-backed (eager mode)');
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable)
            .sort((a, b) => String(a.varName).localeCompare(String(b.varName)));
        if (!requested.length) {
            return { x: new Float64Array(0), rowIndex: new Float64Array(0), yByVar: new Map(), truncated: false };
        }

        let lo = Number(t0);
        let hi = Number(t1);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
            return { x: new Float64Array(0), rowIndex: new Float64Array(0), yByVar: new Map(), truncated: false };
        }
        if (lo > hi) [lo, hi] = [hi, lo];

        const limit = Math.max(1, Math.round(Number(maxRows) || 1)) + 1;
        const sql = this._rawRowsSql(legacyData, requested, { lo, hi, limit, withRowIndex: true });
        const result = await this._interactiveQuery(sql, { signal });
        const xFull = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        const rowIndexFull = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
        const truncated = xFull.length > limit - 1;
        const keep = truncated ? limit - 1 : xFull.length;
        const x = truncated ? xFull.slice(0, keep) : xFull;
        const rowIndex = truncated ? rowIndexFull.slice(0, keep) : rowIndexFull;
        const yByVar = new Map();
        requested.forEach(({ varName }, index) => {
            const values = this._extractColumnAsFloat64(result, index + 2, 'DOUBLE');
            yByVar.set(varName, truncated ? values.slice(0, keep) : values);
        });
        return { x, rowIndex, yByVar, truncated };
    }

    /**
     * The row query behind getRawColumnsRange and streamColumns, kept in one
     * place so the two can never disagree about which rows a range holds.
     *
     * Rows come back in physical storage order, with no ORDER BY — see the
     * comments inside for why a sort is not an option on a large file. `lo`
     * and `hi` are optional: without them the whole table is returned, minus
     * rows with no time (the same rows every other lazy query skips). `limit`
     * is optional too. `withRowIndex` adds the `rn` column getRawColumnsRange
     * hands to the phase code; a stream leaves it out, because for a real
     * time column it is all NULL and costs a slow per-row extraction for
     * nothing, and for generated time it equals `t`.
     */
    _rawRowsSql(legacyData, requested, { lo = null, hi = null, limit = null, withRowIndex = false } = {}) {
        const meta = legacyData._duckdb;
        const tableName = this._fromSql(legacyData, requested.map(item => item.variable));
        const lit = (v) => this._numericLiteral(v);
        const tExpr = this.timeValueSql(legacyData);
        // A text column (a state band, exported) is read as the text it is;
        // as a DOUBLE every value of it would be NULL.
        const valueSelect = requested
            .map(({ variable, varName }, index) => (variable?.dataType === 'string'
                ? `CAST((${this._valueExpressionSql(variable, varName)}) AS VARCHAR) AS v${index}`
                : `${this._valueExpressionSql(variable, varName, { castDouble: true })} AS v${index}`))
            .join(',\n                               ');
        const valueNames = requested.map((_, index) => `v${index}`).join(', ');
        const ranged = Number.isFinite(lo) && Number.isFinite(hi);
        const limitSql = Number.isFinite(limit) ? `LIMIT ${Math.max(1, Math.round(limit))}` : '';

        // `rn` (the file-absolute row index) is only consumed downstream for
        // GENERATED-time files (_transformFetchedPhaseTrajectory maps rn ->
        // display time). For a real time column it is unused, so we must NOT pay
        // for `ROW_NUMBER() OVER (ORDER BY t)` — that is a full-table sort of
        // every row and OOMs DuckDB-WASM on multi-million-row files (surfacing
        // as "Could not fetch raw samples"). Generated time gets its index from
        // the cheap physical-order ROW_NUMBER() OVER () that also defines t.
        // No ORDER BY: a full sort of every matching row (up to millions) is what
        // OOMs DuckDB-WASM in the browser (LIMIT is far above the row count, so
        // top-N never kicks in). Rows come back in physical storage order, which
        // for a time-sorted file IS time order; the FFT's own monotonicity gate
        // catches any file that is not sorted. Same precedent as getPhaseTrajectory.
        if (meta.generatedTime) {
            const where = ranged ? `WHERE t BETWEEN ${lit(lo)} AND ${lit(hi)}` : '';
            return `
                WITH base AS (
                    SELECT (ROW_NUMBER() OVER () - 1)::DOUBLE AS t,
                           ${valueSelect}
                    FROM ${tableName}
                )
                SELECT t,${withRowIndex ? '\n                       t AS rn,' : ''}
                       ${valueNames}
                FROM base
                ${where}
                ${limitSql};
            `;
        }
        const where = ranged ? `WHERE t BETWEEN ${lit(lo)} AND ${lit(hi)}` : 'WHERE t IS NOT NULL';
        return `
            SELECT t,${withRowIndex ? '\n                   CAST(NULL AS DOUBLE) AS rn,' : ''}
                   ${valueNames}
            FROM (
                SELECT ${tExpr} AS t,
                       ${valueSelect}
                FROM ${tableName}
            )
            ${where}
            ${limitSql};
        `;
    }

    /**
     * Every row of the requested columns, a chunk at a time, without ever
     * holding the whole result.
     *
     *   for await (const { x, yByVar, rowStart } of source.streamColumns(data, names)) { … }
     *
     * The rows are the ones getRawColumnsRange would return for the same range,
     * in the same physical order, but with no row cap: this is how a tool gets
     * at a multi-GB file that could never be materialized in one piece. Each
     * chunk holds roughly `chunkRows` rows (whole Arrow batches, so a little
     * more); `rowStart` is the position of its first row in the stream. Memory
     * held at any moment is one chunk plus the batches DuckDB has in flight.
     *
     * Options: `t0`/`t1` to stream a range instead of the whole file,
     * `chunkRows` (default 262,144), and `signal` to cancel. A cancelled stream
     * throws an AbortError; a consumer that simply stops iterating (break,
     * return, an exception of its own) cancels the query behind it too.
     *
     * Each stream runs on a connection of its own, opened for it and closed
     * when it ends. Not the shared connection: a stream over a large CSV can
     * take minutes, and every zoom and overview refresh would queue behind it.
     * Not one shared stream connection either: DuckDB-WASM evaluates one query
     * per connection at a time, so two streams on it run one after the other —
     * and a consumer that walks two files side by side (an export of traces
     * from two lazy files) waits on the second while the first waits on it.
     * Separate connections serve interleaved batch reads without trouble.
     */
    async *streamColumns(legacyData, varNames, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('streamColumns: data is not DuckDB-backed (eager mode)');
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        if (!requested.length) return;

        let lo = Number(options.t0);
        let hi = Number(options.t1);
        const ranged = options.t0 != null && options.t1 != null && Number.isFinite(lo) && Number.isFinite(hi);
        if (ranged && lo > hi) [lo, hi] = [hi, lo];
        const chunkRows = Math.max(1, Math.round(Number(options.chunkRows) || STREAM_DEFAULT_CHUNK_ROWS));
        const signal = options.signal;
        if (signal?.aborted) throw this._queryAbortError();

        const sql = this._rawRowsSql(legacyData, requested, ranged ? { lo, hi } : {});
        yield* this._streamSql(sql, (batches, rowStart) => this._streamChunk(batches, requested, rowStart), { chunkRows, signal });
    }

    /**
     * The times of the rows just outside a source range: the largest time
     * below `lo` and the smallest above `hi` (null where there is none), over
     * the rows streamColumns serves. One aggregate scan, nothing held.
     *
     * An analysis that reads a range together with one neighbouring row on
     * each side (the Integral's: it interpolates the value at a range edge
     * that falls between two samples) streams [before, after] and cuts the
     * neighbours on the transformed time itself.
     */
    async neighborTimes(legacyData, lo, hi, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('neighborTimes: data is not DuckDB-backed (eager mode)');
        const tExpr = this.timeValueSql(legacyData);
        if (!tExpr || !Number.isFinite(Number(lo)) || !Number.isFinite(Number(hi))) return { before: null, after: null };
        const lit = (v) => this._numericLiteral(v);
        const rows = this._arrowRowsToObjects(await this._interactiveQuery(`
            SELECT MAX(t) FILTER (WHERE t < ${lit(Number(lo))})::DOUBLE AS before,
                   MIN(t) FILTER (WHERE t > ${lit(Number(hi))})::DOUBLE AS after
            FROM (SELECT ${tExpr} AS t FROM ${this._fromSql(legacyData, [])})
            WHERE t IS NOT NULL;
        `, { signal }));
        const row = rows[0] || {};
        const asTime = (value) => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value));
        return { before: asTime(row.before), after: asTime(row.after) };
    }

    /**
     * The rows a chunked job reads (src/data/chunk-executor.js): the rows
     * every lazy query serves — the ones with a time, past the profile's row
     * filter — in the file's order, each with its position in the file as
     * read. The positions are what the job's sink rows line up with
     * (_joinedRelationSql); where the file has rows no query serves, they
     * jump.
     *
     *   for await (const { rows, x, yByVar } of source.streamJobColumns(data, names)) { … }
     *
     * `rows` holds the positions, `yByVar` the values. `x` is the time axis
     * (the row's index for a generated one) when `withTime` is set, and null
     * otherwise: the time expression of a calendar column can cost more than
     * the rest of the read. Options as streamColumns, minus the range.
     */
    async *streamJobColumns(legacyData, varNames, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('streamJobColumns: data is not DuckDB-backed (eager mode)');
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        const chunkRows = Math.max(1, Math.round(Number(options.chunkRows) || STREAM_DEFAULT_CHUNK_ROWS));
        const withTime = !!options.withTime;
        const from = this._fromSql(legacyData, requested.map(item => item.variable), { rawRowNumber: true });
        const values = requested
            .map(({ variable, varName }, index) => `, ${this._valueExpressionSql(variable, varName, { castDouble: true })} AS v${index}`)
            .join('');
        let sql;
        if (meta.generatedTime) {
            const time = withTime ? '(ROW_NUMBER() OVER () - 1)::DOUBLE' : 'CAST(NULL AS DOUBLE)';
            sql = `SELECT __omv_raw_rn::DOUBLE AS rn, ${time} AS t${values} FROM ${from}`;
        } else {
            const tExpr = this.timeValueSql(legacyData);
            sql = `SELECT __omv_raw_rn::DOUBLE AS rn, ${withTime ? `${tExpr}::DOUBLE` : 'CAST(NULL AS DOUBLE)'} AS t${values}`
                + ` FROM ${from} WHERE ${tExpr} IS NOT NULL`;
        }
        // From a file position on (a job continued over rows a live update
        // appended): filtered outside, so a generated axis keeps numbering
        // every row.
        if (options.fromRow !== undefined && options.fromRow !== null) {
            const fromRow = Math.max(0, Math.round(Number(options.fromRow) || 0));
            sql = `SELECT * FROM (${sql}) WHERE rn >= ${fromRow}`;
        }
        yield* this._streamSql(sql, (batches) => {
            const column = (idx) => this._joinedColumn(batches, idx);
            const yByVar = new Map();
            requested.forEach(({ varName }, index) => yByVar.set(varName, column(index + 2)));
            return { rows: column(0), x: withTime ? column(1) : null, yByVar };
        }, { chunkRows, signal: options.signal });
    }

    // One query's rows, `chunkRows` at a time, on a connection of its own (see
    // streamColumns for why), with `toChunk(batches, rowStart)` turning the
    // Arrow batches of a chunk into what the caller yields.
    async *_streamSql(sql, toChunk, { chunkRows = STREAM_DEFAULT_CHUNK_ROWS, signal = null } = {}) {
        if (signal?.aborted) throw this._queryAbortError();
        let conn = null;
        let reader = null;
        let sending = null;
        let batches = null;
        let done = false;
        let aborted = false;
        // An abort ends the stream at once, not when DuckDB next delivers a
        // batch: a scan that skips millions of rows before the first one in
        // range can take seconds to deliver it, and the consumer (a
        // superseded FFT, #174) waited all that time to hear it was over.
        let rejectAborted = null;
        const abortedPromise = new Promise((_, reject) => { rejectAborted = reject; });
        abortedPromise.catch(() => null);
        const untilAborted = promise => (signal ? Promise.race([promise, abortedPromise]) : promise);
        const cancel = () => {
            aborted = true;
            rejectAborted(this._queryAbortError());
            if (reader?.cancel) Promise.resolve().then(() => reader.cancel()).catch(() => null);
            // The connection is this stream's alone: interrupting what it
            // runs cannot hit anyone else's query.
            if (conn?.cancelSent) Promise.resolve().then(() => conn.cancelSent()).catch(() => null);
        };
        signal?.addEventListener?.('abort', cancel, { once: true });
        try {
            if (signal?.aborted) throw this._queryAbortError();
            conn = await this._openStreamConnection();
            if (signal?.aborted) throw this._queryAbortError();
            sending = conn.send(sql);
            reader = await untilAborted(sending);
            if (signal?.aborted) throw this._queryAbortError();

            let pending = [];
            let pendingRows = 0;
            let rowStart = 0;
            batches = reader[Symbol.asyncIterator]();
            for (;;) {
                const step = await untilAborted(batches.next());
                if (step.done) break;
                const batch = step.value;
                if (aborted || signal?.aborted) throw this._queryAbortError();
                if (!batch?.numRows) continue;
                pending.push(batch);
                pendingRows += batch.numRows;
                if (pendingRows >= chunkRows) {
                    const chunk = toChunk(pending, rowStart);
                    rowStart += pendingRows;
                    pending = [];
                    pendingRows = 0;
                    yield chunk;
                    if (aborted || signal?.aborted) throw this._queryAbortError();
                }
            }
            if (aborted || signal?.aborted) throw this._queryAbortError();
            if (pendingRows) yield toChunk(pending, rowStart);
            done = true;
        } catch (err) {
            // Cancelling the reader under a pending read makes Arrow throw
            // whatever it trips on (a TypeError reading a schema that is no
            // longer there). The stream was aborted: say that.
            if ((aborted || signal?.aborted) && err?.name !== 'AbortError') throw this._queryAbortError();
            throw err;
        } finally {
            signal?.removeEventListener?.('abort', cancel);
            // A consumer that stopped early leaves DuckDB mid-query. The
            // connection is this stream's alone, so interrupting it cannot hit
            // anyone else's work; closing it is what frees it.
            const cleanup = async () => {
                // Aborted while the query was still being sent: its reader
                // comes later, or never (the interrupt makes the send fail).
                const openReader = reader || (sending ? await sending.catch(() => null) : null);
                if (!done && openReader) {
                    try { await batches?.return?.(); } catch (_) { /* already finished */ }
                    try { await openReader.cancel?.(); } catch (_) { /* already finished */ }
                    try { await conn?.cancelSent?.(); } catch (_) { /* nothing running */ }
                }
                await this._closeStreamConnection(conn);
            };
            // Awaited on an abort too, as before: whoever catches the
            // AbortError finds the stream's connection closed (a job that then
            // drops its sink, a test that counts the connections). It is
            // quick: the query was interrupted when the abort came.
            await cleanup();
        }
    }

    // Each batch is read on its own (a RecordBatch answers getChildAt like a
    // Table does) and the pieces are joined, rather than building an Arrow
    // Table first. Same result, one intermediate object fewer, and no reliance
    // on the batches passing `instanceof` for this module's copy of Arrow —
    // which they do not when the engine was loaded as a separate bundle.
    _streamChunk(batches, requested, rowStart) {
        const column = (idx) => this._joinedColumn(batches, idx);
        const x = column(0);
        const yByVar = new Map();
        requested.forEach(({ varName, variable }, index) => yByVar.set(varName, variable?.dataType === 'string'
            ? batches.flatMap(batch => this._extractColumnAsStrings(batch, index + 1))
            : column(index + 1)));
        return { x, yByVar, rowStart };
    }

    _joinedColumn(batches, idx) {
        const parts = batches.map(batch => this._extractColumnAsFloat64(batch, idx, 'DOUBLE'));
        if (parts.length === 1) return parts[0];
        const out = new Float64Array(parts.reduce((n, part) => n + part.length, 0));
        let at = 0;
        for (const part of parts) { out.set(part, at); at += part.length; }
        return out;
    }

    // ─── Sinks: tool outputs too large to hold ───────────────────────────────
    //
    // A tool the chunked executor runs (src/data/chunk-executor.js) writes its
    // output, as large as the file, to a table in DuckDB: a sink. It has a row
    // for every row of the file as read, in order, so it is read by joining it
    // to the file by position (_joinedRelationSql), and a variable reads it
    // through a sinkColumn in its `_duckdbWindows`. The table lives in the
    // engine's memory, which the file's scans share, so the sinks of every
    // file together are held to a budget (`sinkBudgetBytes`).
    //
    // A sink is the output of one run: a new run writes a new table, and the
    // old one is dropped once nothing reads it. Sinks are never saved — a
    // session keeps the tool's definition, and runs it again.

    /**
     * An empty sink for a file, with `columns` value columns. Returns
     * `{ table, columns }`, `columns` holding the sinkColumn of each value
     * column for the variables that read it.
     */
    async createSink(legacyData, { columns = 1, table: name = null } = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('createSink: data is not DuckDB-backed (eager mode)');
        await this.init();
        const id = ++this._nextSinkId;
        // A result to be kept is written under the name of its key
        // (keptResultTable): whatever had that name is stale — unless a file
        // still reads it (a run whose listing failed), when this one gets a
        // name of its own.
        if (name && this._liveSinks.has(name)) name = null;
        const table = name || `${meta.baseTableName || meta.tableName}_sink_${id}`;
        const entries = Array.from({ length: Math.max(1, columns) }, (_, index) => sinkColumn(table, index));
        const rnColumn = name ? '__omv_sink_rn' : `__omv_sink_rn_${id}`;
        const definition = [`${quoteIdent(rnColumn)} BIGINT`, ...entries.map(entry => `${quoteIdent(entry.column)} DOUBLE`)].join(', ');
        await this._withConnectionLock(async () => {
            if (name) {
                await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(table)}`);
                try { await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE table_name = ${sqlString(table)}`); } catch (_) { /* no catalog */ }
            }
            await this._conn.query(`CREATE TABLE ${table} (${definition})`);
        });
        const sink = { table, rnColumn, columns: entries, rows: 0, bytes: 0 };
        (meta.sinks ||= new Map()).set(table, sink);
        this._liveSinks.set(table, sink);
        return sink;
    }

    // The bytes a sink of `rows` rows and `columns` value columns is counted
    // for: a row number and the values, 8 bytes each. Measured in Chromium
    // (docs/any-size-files.md, 4b-1): fewer once DuckDB compresses the table,
    // so the budget errs on the side of refusing.
    sinkBytesFor(rows, columns = 1) {
        return Math.max(0, Number(rows) || 0) * 8 * (1 + Math.max(1, columns));
    }

    // Bytes the live sinks of every file are counted for, and what is left.
    // With the database in OPFS the limit is the disk the results may take
    // (refreshDiskBudget, measured before the job: the sinks already written
    // are in what the browser counts as used), not the memory setting.
    sinkBudget() {
        let used = 0;
        for (const sink of this._liveSinks.values()) used += sink.bytes;
        if (this.storage.kind === 'opfs') {
            // Not measured (no estimate in this context): no limit but the disk's.
            const free = this._diskBudgetBytes == null ? NaN : Number(this._diskBudgetBytes);
            const limit = Number.isFinite(free) ? used + free : Infinity;
            return { limit, used, available: Math.max(0, limit - used), disk: true };
        }
        const limit = Number(this.sinkBudgetBytes);
        return { limit, used, available: Math.max(0, limit - used) };
    }

    /**
     * Rows for a sink, in order: `write(rows, columns)` takes the file
     * positions of the rows (ascending, as streamJobColumns gives them) and
     * one Float64Array per value column. A position skipped since the last
     * row written gets a row of NULLs, so the sink keeps a row for every row
     * of the file. NaN is stored as NULL, which every lazy query reads as NaN;
     * ±∞ are stored as they are.
     *
     * Rows are inserted `chunkRows` at a time, on a connection of the
     * writer's own (the shared one serves zooms meanwhile). Past the budget,
     * `write` throws an error with code SINK_BUDGET. `finish()` inserts the
     * rest and compacts the table; `abort()` drops it.
     *
     * With `fromRow` the writer rewrites an existing sink from that row on
     * (a job continued over rows a live update appended,
     * src/data/chunk-executor.js): the sink's rows from there are deleted and
     * the new ones inserted in one transaction, so a query sees the sink
     * before or after, never half of it; `abort()` rolls it back and leaves
     * the sink as it was.
     */
    openSinkWriter(legacyData, sink, { chunkRows = STREAM_DEFAULT_CHUNK_ROWS, fromRow = null } = {}) {
        const nColumns = sink.columns.length;
        const bufferRows = Math.max(1, Math.round(Number(chunkRows) || STREAM_DEFAULT_CHUNK_ROWS));
        const rewrite = Number.isFinite(Number(fromRow)) && fromRow !== null;
        let conn = null;
        let rn = new Float64Array(bufferRows);
        let values = Array.from({ length: nColumns }, () => new Float64Array(bufferRows));
        let buffered = 0;
        // A rewrite starts at `fromRow`: what is deleted, and the next row.
        const startRow = rewrite ? Math.max(0, Math.round(Number(fromRow))) : 0;
        let nextRow = startRow;
        let closed = false;
        let transaction = false;
        const rowsBefore = sink.rows;

        // The connection, and for a rewrite the transaction that deletes the
        // rows from `fromRow` on before the first insert.
        const open = async () => {
            if (conn) return conn;
            conn = await this._openStreamConnection();
            if (rewrite) {
                await conn.query('BEGIN TRANSACTION');
                transaction = true;
                await conn.query(`DELETE FROM ${sink.table} WHERE ${quoteIdent(sink.rnColumn)} >= ${startRow}`);
                sink.rows = Math.min(sink.rows, startRow);
                sink.bytes = this.sinkBytesFor(sink.rows, nColumns);
            }
            return conn;
        };

        const insert = async () => {
            if (!buffered) return;
            const budget = this.sinkBudget();
            if (budget.used + this.sinkBytesFor(buffered, nColumns) > budget.limit) throw sinkBudgetError(budget);
            await open();
            const table = this._sinkArrowTable(sink, rn, values, buffered);
            await conn.insertArrowTable(table, { name: sink.table, create: false });
            sink.rows += buffered;
            sink.bytes = this.sinkBytesFor(sink.rows, nColumns);
            buffered = 0;
            rn = new Float64Array(bufferRows);
            values = Array.from({ length: nColumns }, () => new Float64Array(bufferRows));
        };
        return {
            sink,
            // The next file position the sink gets a row for.
            nextRow: () => nextRow,
            write: async (rows, columns) => {
                if (closed) throw new Error('sink writer: write after close');
                let i = 0;
                while (i < rows.length) {
                    const row = rows[i];
                    if (!(row >= nextRow)) throw new Error(`sink writer: row ${row} out of order (next is ${nextRow})`);
                    const room = bufferRows - buffered;
                    if (row > nextRow) {
                        // Rows of the file the job did not read: NULL.
                        const gap = Math.min(row - nextRow, room);
                        for (let k = 0; k < gap; k++) rn[buffered + k] = nextRow + k;
                        for (let c = 0; c < nColumns; c++) values[c].fill(NaN, buffered, buffered + gap);
                        buffered += gap;
                        nextRow += gap;
                    } else {
                        // A run of consecutive rows, copied as a block.
                        const limit = Math.min(rows.length, i + room);
                        let j = i + 1;
                        while (j < limit && rows[j] === row + (j - i)) j++;
                        for (let k = 0; k < j - i; k++) rn[buffered + k] = row + k;
                        for (let c = 0; c < nColumns; c++) values[c].set(columns[c].subarray(i, j), buffered);
                        buffered += j - i;
                        nextRow = row + (j - i);
                        i = j;
                    }
                    if (buffered === bufferRows) await insert();
                }
            },
            finish: async () => {
                if (closed) return sink;
                closed = true;
                try {
                    // A rewrite that wrote nothing still deletes the old tail.
                    if (rewrite) await open();
                    await insert();
                    if (transaction) {
                        await conn.query('COMMIT');
                        transaction = false;
                    }
                    // Compacts what was written while the table grew
                    // (measured: 369 → 221 MB for 20M rows of a sine).
                    try { await conn?.query('CHECKPOINT'); } catch (_) { /* best effort */ }
                } finally {
                    if (transaction) {
                        try { await conn.query('ROLLBACK'); } catch (_) { /* gone with the connection */ }
                        transaction = false;
                        sink.rows = rowsBefore;
                        sink.bytes = this.sinkBytesFor(sink.rows, nColumns);
                    }
                    await this._closeStreamConnection(conn);
                    conn = null;
                }
                this._clearRangeCacheForTable(legacyData?._duckdb?.tableName);
                this._clearRangeCacheForTable(legacyData?._duckdb?.combinedViewName);
                return sink;
            },
            abort: async () => {
                closed = true;
                if (transaction) {
                    try { await conn.query('ROLLBACK'); } catch (_) { /* gone with the connection */ }
                    transaction = false;
                    sink.rows = rowsBefore;
                    sink.bytes = this.sinkBytesFor(sink.rows, nColumns);
                }
                await this._closeStreamConnection(conn);
                conn = null;
                // A rewrite leaves the sink as it was; a new sink goes.
                if (!rewrite) await this.dropSink(legacyData, sink.table);
            },
        };
    }

    // An Arrow table of the first `n` buffered rows: the row number, and the
    // values with NaN as NULL.
    _sinkArrowTable(sink, rn, values, n) {
        const columns = { [sink.rnColumn]: this._rowNumberVector(rn, n) };
        sink.columns.forEach((entry, c) => { columns[entry.column] = this._doubleVector(values[c], n); });
        return new arrow.Table(columns);
    }

    // ─── Dataset tables: a derived dataset of a lazy file ────────────────────
    //
    // A resample or a collapse of a lazy file has an axis of its own and a row
    // count of its own: not a column alongside the file (a sink) but another
    // file. The job writes `(t, col, col, …)` rows to a table, appended in
    // order, and when it is done the table is adopted as a lazy dataset of its
    // own (adoptDatasetTable), read by every lazy query like a file. While the
    // job runs the table is a sink of the source file — cancelled or failed, it
    // goes with the others; closing the source mid-run drops it — and it counts
    // against the sinks' budget. Adopted, it belongs to the dataset, and goes
    // when the dataset is closed (release).

    /**
     * @param {object} legacyData the source file
     * @param {{ timeColumn: string, columns: string[] }} shape column names,
     *   the time first; all DOUBLE
     * @returns {Promise<{ table, timeColumn, columns, rows, bytes, dataset: true }>}
     */
    async createDatasetTable(legacyData, { timeColumn, columns, table: name = null }) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('createDatasetTable: data is not DuckDB-backed (eager mode)');
        if (!columns?.length) throw new Error('createDatasetTable: no columns');
        await this.init();
        const id = ++this._nextSinkId;
        // A dataset to be kept is written under the name of its key (unless a
        // file still reads a table of that name: then one of its own).
        if (name && (this._liveSinks.has(name) || this._keptTablesInUse.has(name))) name = null;
        const table = name || `${meta.baseTableName || meta.tableName}_dataset_${id}`;
        const names = [timeColumn, ...columns];
        if (new Set(names).size !== names.length) throw new Error('createDatasetTable: duplicate column names');
        const definition = names.map(name => `${this._quoteIdent(name)} DOUBLE`).join(', ');
        await this._withConnectionLock(async () => {
            if (name) {
                await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(table)}`);
                try { await this._conn.query(`DELETE FROM ${KEPT_RESULTS_CATALOG} WHERE table_name = ${sqlString(table)}`); } catch (_) { /* no catalog */ }
                this._keptTableNames.delete(table);
            }
            await this._conn.query(`CREATE TABLE ${table} (${definition})`);
        });
        const dataset = { table, timeColumn, columns: columns.slice(), rows: 0, bytes: 0, dataset: true };
        (meta.sinks ||= new Map()).set(table, dataset);
        this._liveSinks.set(table, dataset);
        return dataset;
    }

    /**
     * Rows for a dataset table: `append(t, columns)` takes the times of the rows
     * (ascending) and one array per column, in the table's order. Inserted
     * `chunkRows` at a time on a connection of the writer's own, held to the
     * sinks' budget (the time counts as a column). `finish()` compacts the
     * table; `abort()` drops it.
     */
    openDatasetWriter(legacyData, dataset, { chunkRows = STREAM_DEFAULT_CHUNK_ROWS } = {}) {
        const nColumns = dataset.columns.length;
        const bufferRows = Math.max(1, Math.round(Number(chunkRows) || STREAM_DEFAULT_CHUNK_ROWS));
        let conn = null;
        let time = new Float64Array(bufferRows);
        let values = Array.from({ length: nColumns }, () => new Float64Array(bufferRows));
        let buffered = 0;
        let closed = false;
        const insert = async () => {
            if (!buffered) return;
            const budget = this.sinkBudget();
            if (budget.used + this.sinkBytesFor(buffered, nColumns) > budget.limit) throw sinkBudgetError(budget);
            conn ||= await this._openStreamConnection();
            const columns = { [dataset.timeColumn]: this._doubleVector(time, buffered) };
            dataset.columns.forEach((name, c) => { columns[name] = this._doubleVector(values[c], buffered); });
            await conn.insertArrowTable(new arrow.Table(columns), { name: dataset.table, create: false });
            dataset.rows += buffered;
            dataset.bytes = this.sinkBytesFor(dataset.rows, nColumns);
            buffered = 0;
            time = new Float64Array(bufferRows);
            values = Array.from({ length: nColumns }, () => new Float64Array(bufferRows));
        };
        return {
            dataset,
            append: async (t, columns) => {
                if (closed) throw new Error('dataset writer: append after close');
                if (!t?.length) return;
                if (columns.length !== nColumns) throw new Error(`dataset writer: ${columns.length} columns for a table of ${nColumns}`);
                let i = 0;
                while (i < t.length) {
                    const take = Math.min(t.length - i, bufferRows - buffered);
                    time.set(t.subarray(i, i + take), buffered);
                    for (let c = 0; c < nColumns; c++) values[c].set(columns[c].subarray(i, i + take), buffered);
                    buffered += take;
                    i += take;
                    if (buffered === bufferRows) await insert();
                }
            },
            finish: async () => {
                if (closed) return dataset;
                closed = true;
                try {
                    await insert();
                    try { await conn?.query('CHECKPOINT'); } catch (_) { /* best effort */ }
                } finally {
                    await this._closeStreamConnection(conn);
                    conn = null;
                }
                return dataset;
            },
            abort: async () => {
                closed = true;
                await this._closeStreamConnection(conn);
                conn = null;
                await this.dropSink(legacyData, dataset.table);
            },
        };
    }

    /**
     * A dataset table as a lazy file of its own: the `{ metadata, variables,
     * tree, _duckdb }` the lazy loader builds for a file, with an overview
     * sampled from the table, the row count known, and the table as the
     * relation every query reads. The table stops being a sink of the source
     * (it is no longer dropped with the source's sinks) and becomes the
     * dataset's: `release(dataset)` drops it.
     *
     * @param {object} legacyData the source file the table was a sink of
     * @param {object} dataset from createDatasetTable, written and finished
     * @param {{ timeName?: string, timeKind?: 'numeric'|'datetime', overviewPoints?: number }} options
     *   `timeName` names the axis variable (the column's name by default);
     *   a datetime axis holds epoch milliseconds, as the lazy loader's does.
     */
    async adoptDatasetTable(legacyData, dataset, { timeName = null, timeKind = 'numeric', overviewPoints = 10000 } = {}) {
        const sourceMeta = legacyData?._duckdb;
        if (!sourceMeta?.sinks?.has(dataset.table)) throw new Error('adoptDatasetTable: not a dataset table of this file');
        sourceMeta.sinks.delete(dataset.table);
        const table = dataset.table;
        const columnNames = [dataset.timeColumn, ...dataset.columns];
        const columnTypes = columnNames.map(() => 'DOUBLE');
        const kind = timeKind === 'datetime' ? 'datetime' : 'numeric';
        const timeInfo = {
            name: timeName || dataset.timeColumn,
            description: kind === 'datetime' ? '[datetime]' : '',
            timeKind: kind,
            sourceNames: [dataset.timeColumn],
            sql: this._quoteIdent(dataset.timeColumn),
        };
        const projection = this._projectionSql(columnNames, timeInfo, null);
        const totalRows = Number(dataset.rows) || 0;
        const points = Math.max(2, Math.round(Number(overviewPoints) || 10000));
        // The table was written in time order: every stride-th row by its
        // position, numbered in a streaming window, and only those sorted.
        // _overviewSql numbers the rows ORDER BY time, which sorts the whole
        // table — on 20 M rows that ran the engine out of its 3 GiB.
        const stride = Math.max(1, Math.ceil(totalRows / points));
        const dataSql = totalRows <= points
            ? `SELECT ${projection} FROM ${table} ORDER BY "__omv_time" ASC NULLS LAST`
            : `SELECT ${projection} FROM (SELECT *, ROW_NUMBER() OVER () - 1 AS __omv_rn FROM ${table})
               WHERE __omv_rn % ${stride} = 0 OR __omv_rn = ${totalRows - 1} ORDER BY __omv_rn`;
        const result = await this._withConnectionLock(() => this._conn.query(dataSql));
        const projectedNames = result.schema.fields.map(f => f.name);
        const projectedTypes = result.schema.fields.map((f, i) => (i === 0 ? 'DOUBLE' : String(f.type || '').toUpperCase()));
        const legacy = this._buildLegacyFromArrow(result, projectedNames, projectedTypes, 0, totalRows, timeInfo, { format: 'dataset' });
        // The overview keeps the first and the last row, so its ends are the
        // table's; the count is the table's, not the overview's.
        legacy.metadata.numTimesteps = totalRows;
        legacy.metadata.format = 'dataset';
        legacy.metadata.csv = false;
        legacy._duckdb = {
            source: this,
            handle: null,
            tableName: table,
            baseTableName: table,
            combinedViewName: null,
            appendTableName: null,
            readExpr: table,
            readWhere: '',
            timeColumn: dataset.timeColumn,
            timeExprSql: timeInfo.sql,
            generatedTime: false,
            projectionSql: projection,
            rawColumnNames: columnNames.slice(),
            rawColumnTypes: columnTypes,
            csvProfile: null,
            totalRows,
            overviewPoints: Math.min(points, Math.max(2, totalRows)),
            viewMode: false,
            appendRows: 0,
            appendBytes: 0,
            deltaHandles: [],
            // Its own table is its first "sink": dropped when it is released,
            // and still counted against the budget while it lives.
            sinks: new Map([[table, dataset]]),
            dataset: true,
        };
        return legacy;
    }

    // ─── Work tables: a job's second pass ────────────────────────────────────
    //
    // A zero-phase filter runs forward over a stretch as long as the file, then
    // backward over what the forward pass gave. The forward outputs of such a
    // stretch go to a work table, `(rn, v)` rows appended in ascending order
    // of the file position; the backward pass reads it back by ranges of
    // `rn`, last range first, and replaces those rows of the sink with the
    // final values. A work table is never joined to the file: rows only for
    // the stretch's own samples, NaN kept as NaN. It counts against the budget
    // and is dropped like a sink (dropSink), when the job ends or fails.

    async createWorkTable(legacyData) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('createWorkTable: data is not DuckDB-backed (eager mode)');
        await this.init();
        const id = ++this._nextSinkId;
        const table = `${meta.baseTableName || meta.tableName}_work_${id}`;
        await this._withConnectionLock(() => this._conn.query(`CREATE TABLE ${table} (rn BIGINT, v DOUBLE)`));
        const work = { table, rnColumn: 'rn', columns: [{ column: 'v' }], rows: 0, bytes: 0, work: true };
        (meta.sinks ||= new Map()).set(table, work);
        this._liveSinks.set(table, work);
        return work;
    }

    /**
     * Rows for a work table: `append(rows, values)` takes file positions in
     * ascending order and their values. Inserted `chunkRows` at a time on a
     * connection of the writer's own, held to the sinks' budget.
     */
    openWorkWriter(legacyData, work, { chunkRows = STREAM_DEFAULT_CHUNK_ROWS } = {}) {
        const bufferRows = Math.max(1, Math.round(Number(chunkRows) || STREAM_DEFAULT_CHUNK_ROWS));
        let conn = null;
        let rn = new Float64Array(bufferRows);
        let values = new Float64Array(bufferRows);
        let buffered = 0;
        let closed = false;
        const insert = async () => {
            if (!buffered) return;
            const budget = this.sinkBudget();
            if (budget.used + this.sinkBytesFor(buffered, 1) > budget.limit) throw sinkBudgetError(budget);
            conn ||= await this._openStreamConnection();
            const table = new arrow.Table({
                rn: this._rowNumberVector(rn, buffered),
                v: arrow.makeVector(values.slice(0, buffered)),
            });
            await conn.insertArrowTable(table, { name: work.table, create: false });
            work.rows += buffered;
            work.bytes = this.sinkBytesFor(work.rows, 1);
            buffered = 0;
        };
        return {
            append: async (rows, column) => {
                if (closed) throw new Error('work writer: append after close');
                for (let i = 0; i < rows.length; i++) {
                    rn[buffered] = rows[i];
                    values[buffered] = column[i];
                    buffered++;
                    if (buffered === bufferRows) {
                        await insert();
                        rn = new Float64Array(bufferRows);
                        values = new Float64Array(bufferRows);
                    }
                }
            },
            finish: async () => {
                if (closed) return;
                closed = true;
                try {
                    await insert();
                } finally {
                    await this._closeStreamConnection(conn);
                    conn = null;
                }
            },
            abort: async () => {
                closed = true;
                await this._closeStreamConnection(conn);
                conn = null;
            },
        };
    }

    /**
     * A job's second pass over a sink: `read(lo, hi)` gives the work table's
     * rows with lo ≤ rn < hi, ascending — `{ rows, values }` — and
     * `write(rows, values)` replaces those rows of the sink's first column
     * (NaN stored as NULL, as the writer stores it). The rows of a sink are
     * replaced where they are, so the sink keeps its order and still lines up
     * with the file. `close()` compacts the sink.
     */
    async openSinkUpdater(legacyData, sink, work) {
        const conn = await this._openStreamConnection();
        const id = ++this._nextSinkId;
        const scratch = `${sink.table}_update_${id}`;
        const target = quoteIdent(sink.columns[0].column);
        const rnColumn = `${sink.table}.${quoteIdent(sink.rnColumn)}`;
        const lit = (v) => this._numericLiteral(v);
        return {
            read: async (lo, hi) => {
                const result = await conn.query(
                    `SELECT rn::DOUBLE AS rn, v FROM ${work.table} WHERE rn >= ${lit(lo)} AND rn < ${lit(hi)} ORDER BY rn`);
                return {
                    rows: this._extractColumnAsFloat64(result, 0, 'DOUBLE'),
                    values: this._extractColumnAsFloat64(result, 1, 'DOUBLE'),
                };
            },
            write: async (rows, values) => {
                if (!rows.length) return;
                const table = new arrow.Table({
                    rn: this._rowNumberVector(rows, rows.length),
                    v: this._doubleVector(values, values.length),
                });
                await conn.insertArrowTable(table, { name: scratch, create: true });
                try {
                    await conn.query(`UPDATE ${sink.table} SET ${target} = u.v FROM ${scratch} u
                        WHERE ${rnColumn} = u.rn AND ${rnColumn} BETWEEN ${lit(rows[0])} AND ${lit(rows[rows.length - 1])}`);
                } finally {
                    await conn.query(`DROP TABLE IF EXISTS ${scratch}`);
                }
            },
            close: async () => {
                try { await conn.query('CHECKPOINT'); } catch (_) { /* best effort */ }
                await this._closeStreamConnection(conn);
                this._clearRangeCacheForTable(legacyData?._duckdb?.tableName);
            },
        };
    }

    // The row numbers of `n` rows as an Arrow vector: Int32 while they fit
    // (DuckDB widens them to BIGINT), BigInt64 beyond.
    _rowNumberVector(rn, n) {
        const last = n ? rn[n - 1] : 0;
        if (last < 2147483647) return arrow.makeVector(Int32Array.from(rn.subarray(0, n)));
        const wide = new BigInt64Array(n);
        for (let i = 0; i < n; i++) wide[i] = BigInt(rn[i]);
        return arrow.makeVector(wide);
    }

    // `n` doubles as an Arrow vector, NaN as NULL (the lazy convention).
    _doubleVector(values, n) {
        const data = values.subarray(0, n);
        const bitmap = new Uint8Array(Math.ceil(n / 8));
        let nullCount = 0;
        for (let i = 0; i < n; i++) {
            if (Number.isNaN(data[i])) nullCount++;
            else bitmap[i >> 3] |= 1 << (i & 7);
        }
        return arrow.makeVector(arrow.makeData({
            type: new arrow.Float64(),
            length: n,
            nullCount,
            nullBitmap: nullCount ? bitmap : null,
            data,
        }));
    }

    // Whether a sink still exists: a reload or a closed file drops them.
    hasSink(table) {
        return !!table && this._liveSinks.has(table);
    }

    // Drop a sink. Safe to call twice, and on a sink of a file already closed.
    async dropSink(legacyData, table) {
        if (!table) return;
        const sink = this._liveSinks.get(table) || legacyData?._duckdb?.sinks?.get(table);
        const owned = !!legacyData?._duckdb?.sinks?.has(table);
        legacyData?._duckdb?.sinks?.delete(table);
        // A kept result stays for the next session that asks for it; only
        // _trimKeptResults and clearKeptResults drop it. It is live while a
        // file still reads it.
        if (sink?.kept || this._keptTableNames.has(table)) {
            if (sink && owned) sink.refs = Math.max(0, (sink.refs || 1) - 1);
            if (!sink || !(sink.refs > 0)) this._liveSinks.delete(table);
            return;
        }
        this._liveSinks.delete(table);
        if (!this._conn) return;
        try {
            await this._withConnectionLock(() => this._conn.query(`DROP TABLE IF EXISTS ${table}`));
        } catch (_) { /* already gone */ }
        this._clearRangeCacheForTable(legacyData?._duckdb?.tableName);
    }

    // Connections opened for streams, tracked so shutdown() can close any that
    // a stream still holds.
    async _openStreamConnection() {
        await this.init();
        const conn = await this._db.connect();
        (this._streamConns ||= new Set()).add(conn);
        return conn;
    }

    async _closeStreamConnection(conn) {
        if (!conn) return;
        this._streamConns?.delete(conn);
        try { await conn.close(); } catch (_) { /* already gone */ }
    }

    /**
     * The Repeated marks of a lazy file for a window: per screen column of
     * [t0, t1] that holds a repeated instant (consecutive rows at one time),
     * how many it holds, the longest run and its instant; and how many
     * repeated instants the whole file has. One streamed pass over the file,
     * an O(columns) result. A time axis generated from the row number repeats
     * nothing, and is not read. See repeated-buckets-sql.js.
     */
    async getRepeatedColumns(legacyData, t0, t1, columns, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getRepeatedColumns: data is not DuckDB-backed (eager mode)');
        if (meta.generatedTime) return { marks: [], total: 0 };
        let lo = Number(t0);
        let hi = Number(t1);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { marks: [], total: NaN };
        if (lo > hi) [lo, hi] = [hi, lo];
        const sql = buildRepeatedColumnsSql(
            this._timeExpressionSql(legacyData, meta), meta.tableName,
            (v) => this._numericLiteral(v), lo, hi, columns, options?.minRun);
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        return repeatedColumnsFromRows(
            this._extractColumnAsFloat64(result, 0, 'DOUBLE'),
            this._extractColumnAsFloat64(result, 1, 'DOUBLE'),
            this._extractColumnAsFloat64(result, 2, 'DOUBLE'),
            this._extractColumnAsFloat64(result, 3, 'DOUBLE'),
        );
    }

    /**
     * Truthful Missing/NaN detection for a lazy file over a visible range.
     * Buckets the range into `nBuckets` (~one per pixel) and returns, per bucket
     * that held rows, how many rows fell in it, how many had a non-finite value
     * for ANY of `varNames`, and the first/last observed timestamp. The bounds
     * distinguish real sampling gaps from empty pixel buckets JS-side. One
     * O(nBuckets) result — no full-resolution arrays in JS and no sort. See
     * missing-buckets-sql.js for the pure builder/reducer.
     */
    async getMissingIntervals(legacyData, varNames, t0, t1, nBuckets = 1500, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getMissingIntervals: data is not DuckDB-backed (eager mode)');
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        let lo = Number(t0);
        let hi = Number(t1);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { buckets: [] };
        if (lo > hi) [lo, hi] = [hi, lo];

        const baseTime = this._timeExpressionSql(legacyData, meta);
        const valueExprs = requested.map(({ variable, varName }) =>
            this._valueExpressionSql(variable, varName, { castDouble: true }));

        const sql = buildMissingBucketsSql(
            baseTime, this._fromSql(legacyData, requested.map(item => item.variable)), valueExprs,
            (v) => this._numericLiteral(v), lo, hi, nBuckets, !!meta.generatedTime);
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        const b = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        const nTotal = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
        const nMissing = this._extractColumnAsFloat64(result, 2, 'DOUBLE');
        const tMin = this._extractColumnAsFloat64(result, 3, 'DOUBLE');
        const tMax = this._extractColumnAsFloat64(result, 4, 'DOUBLE');
        const n = Math.min(b.length, nTotal.length, nMissing.length, tMin.length, tMax.length);
        const buckets = new Array(n);
        for (let i = 0; i < n; i++) {
            buckets[i] = {
                b: b[i],
                nTotal: nTotal[i],
                nMissing: nMissing[i],
                tMin: tMin[i],
                tMax: tMax[i],
            };
        }
        return { buckets };
    }

    /**
     * Step histogram of the whole file for the Gaps tool's automatic step
     * (utils/sampling-gaps.js nominalStepFromHistogram). Source time units.
     * Returns `{ bins: [{ key, count, sum }], positive }`.
     */
    async getStepHistogram(legacyData, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getStepHistogram: data is not DuckDB-backed (eager mode)');
        const sql = buildStepHistogramSql(this._timeExpressionSql(legacyData, meta), meta.tableName, STEP_BINS_PER_EFOLD);
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        const keys = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        const counts = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
        const sums = this._extractColumnAsFloat64(result, 2, 'DOUBLE');
        const n = Math.min(keys.length, counts.length, sums.length);
        const bins = [];
        let positive = 0;
        for (let i = 0; i < n; i++) {
            bins.push({ key: keys[i], count: counts[i], sum: sums[i] });
            positive += counts[i];
        }
        return { bins, positive };
    }

    /**
     * Gap count and estimated missing samples over the whole file, for a step
     * and threshold factor in source time units. Returns `{ gaps, missing }`.
     */
    async getGapSummary(legacyData, dt, factor, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getGapSummary: data is not DuckDB-backed (eager mode)');
        const step = Number(dt);
        const f = Number(factor);
        if (!(step > 0) || !(f > 0)) return { gaps: 0, missing: 0 };
        const sql = buildGapSummarySql(
            this._timeExpressionSql(legacyData, meta), meta.tableName, (v) => this._numericLiteral(v), step, f);
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        return {
            gaps: this._extractColumnAsFloat64(result, 0, 'DOUBLE')[0] || 0,
            missing: this._extractColumnAsFloat64(result, 1, 'DOUBLE')[0] || 0,
        };
    }

    /**
     * What a state band draws for [t0, t1] (source time units; see
     * state-runs-sql.js). Up to `maxRuns` changes: `{ mode: 'changes', t,
     * values }`, the first row being the one holding at t0. More: `{ mode:
     * 'columns', rows: [{ b, value, changes }] }`, one per screen column.
     */
    async getStateRuns(legacyData, varName, t0, t1, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getStateRuns: data is not DuckDB-backed (eager mode)');
        const variable = legacyData.variables?.[varName];
        if (!variable) return { mode: 'changes', t: new Float64Array(0), values: [] };
        let lo = Number(t0);
        let hi = Number(t1);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { mode: 'changes', t: new Float64Array(0), values: [] };
        if (lo > hi) [lo, hi] = [hi, lo];
        const maxRuns = Math.max(1, Math.floor(options.maxRuns || 4000));
        const columns = Math.max(1, Math.floor(options.columns || 500));
        const timeExpr = this._timeExpressionSql(legacyData, meta);
        const valueExpr = this._valueExpressionSql(variable, varName);
        const from = this._fromSql(legacyData, [variable]);
        const lit = (v) => this._numericLiteral(v);
        const changes = await this._interactiveQuery(
            buildStateChangesSql(timeExpr, valueExpr, from, lit, lo, hi, maxRuns + 1),
            { signal: options.signal });
        if (changes.numRows <= maxRuns) {
            return {
                mode: 'changes',
                t: this._extractColumnAsFloat64(changes, 0, 'DOUBLE'),
                values: this._extractColumnAsStrings(changes, 1),
            };
        }
        const result = await this._interactiveQuery(
            buildStateColumnsSql(timeExpr, valueExpr, from, lit, lo, hi, columns),
            { signal: options.signal });
        const b = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        const values = this._extractColumnAsStrings(result, 1);
        const counts = this._extractColumnAsFloat64(result, 2, 'DOUBLE');
        const rows = [];
        for (let i = 0; i < b.length; i++) rows.push({ b: b[i], value: values[i], changes: counts[i] });
        return { mode: 'columns', rows, columns };
    }

    /**
     * The distinct values of a text column in order of first appearance, at
     * most `limit` + 1 of them (one more than the band colours tells it to
     * stop colouring by value). Cached on the data object: the colours of a
     * band must not depend on the view.
     */
    async getStateValues(legacyData, varName, limit = 16, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getStateValues: data is not DuckDB-backed (eager mode)');
        const variable = legacyData.variables?.[varName];
        if (!variable) return [];
        const sql = buildStateValuesSql(
            this._timeExpressionSql(legacyData, meta),
            this._valueExpressionSql(variable, varName),
            this._fromSql(legacyData, [variable]),
            limit + 1);
        const result = await this._interactiveQuery(sql, { signal: options.signal });
        return this._extractColumnAsStrings(result, 0);
    }

    // The time expression used by the diagnostics queries — identical to the one
    // the viewport queries read, so the numbers describe the plotted axis.
    _timeExpressionSql(legacyData, meta) {
        const timeKind = legacyData?.metadata?.timeKind;
        const escTime = (meta.timeColumn || '').replace(/"/g, '""');
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);
        return meta.generatedTime ? '(ROW_NUMBER() OVER () - 1)::DOUBLE' : tExpr;
    }

    /**
     * Time-axis diagnostics, phase 1: sample count, bounds and repeated
     * timestamps. A plain streaming aggregate — no sort, no window — so it stays
     * cheap on very large files and already answers most of the question.
     * Returns the raw accumulator from time-axis-diagnostics.js.
     */
    async getTimeAxisSummary(legacyData, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getTimeAxisSummary: data is not DuckDB-backed (eager mode)');
        const sql = buildTimeAxisSummarySql(this._timeExpressionSql(legacyData, meta), meta.tableName);
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        const read = index => this._extractColumnAsFloat64(result, index, 'DOUBLE')[0];
        return rawFromTimeAxisSummary({
            n: read(0),
            tMin: read(1),
            tMax: read(2),
            nDistinct: read(3),
        });
    }

    /**
     * Time-axis diagnostics, phase 2: the median Δt, the min/max around it, the
     * intervals too short to be steps of their own, and the gap count. Needs
     * consecutive steps, hence ORDER BY — the expensive half, split out so the
     * caller can show phase 1 immediately and let the user cancel this one.
     * Both thresholds are ratios of the median, so this query needs nothing
     * from phase 1.
     */
    async getTimeAxisSteps(legacyData, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getTimeAxisSteps: data is not DuckDB-backed (eager mode)');
        const sql = buildTimeAxisStepsSql(
            this._timeExpressionSql(legacyData, meta),
            meta.tableName,
            value => this._numericLiteral(value),
        );
        const result = await this._interactiveQuery(sql, { signal: options?.signal });
        const read = index => this._extractColumnAsFloat64(result, index, 'DOUBLE')[0];
        return {
            dtMedian: read(0),
            dtMin: read(1),
            dtMax: read(2),
            coincident: read(3),
            gaps: read(4),
        };
    }

    async _queryColumnsRange(legacyData, meta, requested, t0, t1, maxPoints = 4000, { rows: wantRows = false } = {}) {
        const queryStartedAt = this._now();
        const timeCol = meta.timeColumn;
        const escTime = timeCol.replace(/"/g, '""');
        const tableName = this._fromSql(legacyData, requested.map(item => item.variable));
        const lit = (v) => this._numericLiteral(v);
        // Express the time column in the same units the rest of the app uses
        // (Unix milliseconds for datetime, raw numeric otherwise) so the JS
        // side never has to translate between encodings.
        const timeKind = legacyData?.metadata?.timeKind;
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);

        // GROUP BY time-bucket gives O(maxPoints) output regardless of how
        // many input rows match — far cheaper than `COUNT(*) OVER ()` +
        // `ROW_NUMBER() OVER (ORDER BY t)` for wide ranges where the input
        // set is large.
        const span = t1 - t0;
        if (!Number.isFinite(span) || span <= 0) {
            return { x: new Float64Array(0), yByVar: new Map(requested.map(({ varName }) => [varName, new Float64Array(0)])) };
        }
        const estimatedRows = this._estimateRowsInRange(legacyData, meta, t0, t1);
        const rawLimit = Math.ceil(maxPoints * 1.2);
        const valueSelect = requested
            .map(({ variable, varName }, index) => `${this._valueExpressionSql(variable, varName, { castDouble: true })} AS v${index}`)
            .join(',\n                       ');
        // The rows of the window, as they are. `exactRows` unless the LIMIT
        // may have cut them (the estimate that chose this path was too low).
        const rowsResult = (result, mode) => {
            const extractStartedAt = this._now();
            const yByVar = new Map();
            requested.forEach(({ varName }, index) => {
                yByVar.set(varName, this._extractColumnAsFloat64(result, index + 1, 'DOUBLE'));
            });
            const x = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
            return {
                x,
                yByVar,
                exactRows: x.length < rawLimit,
                _perf: this._rangePerf({
                    mode, startedAt: queryStartedAt, extractStartedAt, result,
                    rows: x.length, requested, t0, t1, maxPoints, estimatedRows,
                }),
            };
        };
        // Min/max buckets, each with its row count (the last column). With
        // `rows` asked for, the counts say what no estimate can on a file whose
        // rows were never counted: how many rows the window really holds. Few
        // enough, and the rows are returned instead — straight from the
        // buckets when each holds one row (its min is that row), otherwise by
        // reading them (`readRows`, one more scan of the window).
        const bucketsResult = async (result, mode, readRows) => {
            const extractStartedAt = this._now();
            if (wantRows) {
                const counts = this._extractColumnAsFloat64(result, 2 + requested.length * 2, 'DOUBLE');
                let total = 0;
                let single = true;
                for (let b = 0; b < counts.length; b++) {
                    total += counts[b];
                    if (counts[b] !== 1) single = false;
                }
                if (total > 0 && total < rawLimit) {
                    if (!single) return readRows(`${mode}+rows`);
                    const yByVar = new Map();
                    requested.forEach(({ varName }, index) => {
                        yByVar.set(varName, this._extractColumnAsFloat64(result, 2 + index * 2, 'DOUBLE'));
                    });
                    const x = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
                    return {
                        x,
                        yByVar,
                        exactRows: true,
                        _perf: this._rangePerf({
                            mode: `${mode}-rows`, startedAt: queryStartedAt, extractStartedAt, result,
                            rows: x.length, requested, t0, t1, maxPoints, estimatedRows,
                        }),
                    };
                }
            }
            const { x, yByVar } = this._expandMinMaxBucketResult(result, requested);
            return {
                x,
                yByVar,
                exactRows: false,
                _perf: this._rangePerf({
                    mode, startedAt: queryStartedAt, extractStartedAt, result,
                    rows: x.length, requested, t0, t1, maxPoints, estimatedRows,
                }),
            };
        };
        if (meta.generatedTime) {
            const generatedValueSelect = requested
                .map(({ variable, varName }, index) => `${this._valueExpressionSql(variable, varName, { castDouble: true })} AS v${index}`)
                .join(',\n                           ');
            const generatedValueNames = requested.map((_, index) => `v${index}`).join(', ');
            // The row number is the only column computed over every row; the
            // values are read for the rows in the window only (a value cast
            // per row of a CSV costs as much as the scan).
            const numbered = `
                    WITH numbered AS (
                        SELECT (ROW_NUMBER() OVER () - 1)::DOUBLE AS __omv_row, *
                        FROM ${tableName}
                    )`;
            const readRows = async (mode) => {
                const sql = `${numbered}
                    SELECT __omv_row AS t,
                           ${generatedValueSelect}
                    FROM numbered
                    WHERE __omv_row BETWEEN ${lit(t0)} AND ${lit(t1)}
                    ORDER BY __omv_row
                    LIMIT ${rawLimit};
                `;
                return rowsResult(await this._interactiveQuery(sql), mode);
            };
            if (Number.isFinite(estimatedRows) && estimatedRows > 0 && estimatedRows <= rawLimit) {
                return readRows('raw-index');
            }
            const maxBuckets = Math.max(1, Math.floor(maxPoints / 2));
            const aggregateSelect = this._minMaxBucketAggregateSql(requested);
            const sql = `${numbered},
                visible AS (
                    SELECT __omv_row AS t,
                           ${generatedValueSelect}
                    FROM numbered
                    WHERE __omv_row BETWEEN ${lit(t0)} AND ${lit(t1)}
                ),
                bucketed AS (
                    SELECT t,
                           ${generatedValueNames},
                           CAST(LEAST(${maxBuckets - 1},
                                FLOOR((t - ${lit(t0)}) / NULLIF(${lit(t1)} - ${lit(t0)}, 0) * ${maxBuckets})) AS BIGINT) AS bucket
                    FROM visible
                )
                SELECT MIN(t) AS t_lo,
                       MAX(t) AS t_hi,
                       ${aggregateSelect},
                       COUNT(*)::DOUBLE AS n
                FROM bucketed
                GROUP BY bucket
                ORDER BY bucket;
            `;
            return bucketsResult(await this._interactiveQuery(sql), 'bucket-index', readRows);
        }
        const readRows = async (mode) => {
            const sql = `
                SELECT ${tExpr} AS t,
                       ${valueSelect}
                FROM ${tableName}
                WHERE ${tExpr} BETWEEN ${lit(t0)} AND ${lit(t1)}
                ORDER BY t
                LIMIT ${rawLimit};
            `;
            return rowsResult(await this._interactiveQuery(sql), mode);
        };
        if (Number.isFinite(estimatedRows) && estimatedRows > 0 && estimatedRows <= rawLimit) {
            return readRows('raw');
        }
        const maxBuckets = Math.max(1, Math.floor(maxPoints / 2));
        const aggregateSelect = this._minMaxBucketAggregateSql(requested);
        const sql = `
            WITH visible AS (
                SELECT ${tExpr} AS t,
                       ${valueSelect}
                FROM ${tableName}
                WHERE ${tExpr} BETWEEN ${lit(t0)} AND ${lit(t1)}
            ),
            bucketed AS (
                SELECT t,
                       ${requested.map((_, index) => `v${index}`).join(', ')},
                       CAST(LEAST(${maxBuckets - 1},
                                  GREATEST(0,
                                           FLOOR((t - ${lit(t0)})
                                                 * ${maxBuckets} / ${lit(span)})))
                            AS BIGINT) AS bucket
                FROM visible
            )
            SELECT MIN(t) AS t_lo,
                   MAX(t) AS t_hi,
                   ${aggregateSelect},
                   COUNT(*)::DOUBLE AS n
            FROM bucketed
            GROUP BY bucket
            ORDER BY bucket;
        `;
        return bucketsResult(await this._interactiveQuery(sql), 'aggregate', readRows);
    }

    _rangePerf({ mode, startedAt, extractStartedAt, result, rows, requested, t0, t1, maxPoints, estimatedRows }) {
        const finishedAt = this._now();
        const queryPerf = result?._omvPerf || {};
        return {
            mode,
            vars: requested.length,
            rows,
            target: maxPoints,
            span: t1 - t0,
            estimatedRows: Number.isFinite(estimatedRows) ? Math.round(estimatedRows) : null,
            queryMs: this._roundMs(queryPerf.totalMs ?? (extractStartedAt - startedAt)),
            sendMs: this._roundMs(queryPerf.sendMs),
            readMs: this._roundMs(queryPerf.readMs),
            extractMs: this._roundMs(finishedAt - extractStartedAt),
            totalMs: this._roundMs(finishedAt - startedAt),
            cacheHit: false,
        };
    }

    // Per-bucket MIN and MAX of every requested value column (v0..vN-1). Using
    // min/max instead of AVG keeps the amplitude envelope truthful at every zoom
    // level — AVG flattened the peaks so the Y axis appeared to shrink when
    // zooming out. Emits two value columns per variable: min{i}, max{i}.
    _minMaxBucketAggregateSql(requested) {
        return requested
            .map((_, index) => `MIN(v${index}) AS min${index}, MAX(v${index}) AS max${index}`)
            .join(',\n                   ');
    }

    // Expand a MIN(t)/MAX(t)/min_i/max_i bucket result into a plottable series:
    // two points per bucket — (t_lo, min…) then (t_hi, max…) — so each bucket
    // draws its true vertical extent (the same idea as the eager min/max
    // downsampler). Column layout: 0=t_lo, 1=t_hi, then min_i,max_i per variable.
    _expandMinMaxBucketResult(result, requested) {
        const tLo = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        const tHi = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
        const nb = Math.min(tLo.length, tHi.length);
        const x = new Float64Array(nb * 2);
        for (let b = 0; b < nb; b++) { x[2 * b] = tLo[b]; x[2 * b + 1] = tHi[b]; }
        const yByVar = new Map();
        requested.forEach(({ varName }, index) => {
            const minCol = this._extractColumnAsFloat64(result, 2 + index * 2, 'DOUBLE');
            const maxCol = this._extractColumnAsFloat64(result, 3 + index * 2, 'DOUBLE');
            const y = new Float64Array(nb * 2);
            for (let b = 0; b < nb; b++) { y[2 * b] = minCol[b]; y[2 * b + 1] = maxCol[b]; }
            yByVar.set(varName, y);
        });
        return { x, yByVar };
    }

    _estimateRowsInRange(legacyData, meta, t0, t1) {
        const totalRows = Number(meta?.totalRows);
        const dataStart = Number(legacyData?.metadata?.timeStart);
        const dataEnd = Number(legacyData?.metadata?.timeEnd);
        const span = Math.abs(t1 - t0);
        const fullSpan = dataEnd - dataStart;
        if (!Number.isFinite(totalRows) || totalRows <= 0) return NaN;
        if (!Number.isFinite(span) || span <= 0) return NaN;
        if (!Number.isFinite(fullSpan) || fullSpan <= 0) return NaN;
        return totalRows * Math.min(1, span / fullSpan);
    }

    _rangeCacheKey(meta, requested, t0, t1, maxPoints) {
        const tableName = meta?.tableName;
        if (!tableName) return null;
        const vars = requested.map(({ varName, variable }) => `${varName}\u001d${this._dataToolCacheToken(variable)}`).join('\u001f');
        return [tableName, vars, this._roundedRangeKey(t0), this._roundedRangeKey(t1), Math.round(maxPoints)].join('\u001e');
    }

    _phaseCacheKey(meta, requested, sourceRange, maxPoints) {
        const tableName = meta?.tableName;
        if (!tableName) return null;
        const vars = requested.map(({ varName, variable }) => `${varName}\u001d${this._dataToolCacheToken(variable)}`).join('\u001f');
        const rangeKey = Array.isArray(sourceRange) && sourceRange.length >= 2
            ? `${this._roundedRangeKey(Number(sourceRange[0]))}\u001f${this._roundedRangeKey(Number(sourceRange[1]))}`
            : 'full';
        const version = [
            Number(meta.appendRows) || 0,
            Number(meta.appendBytes) || 0,
            Number(meta.totalRows) || '',
        ].join('\u001f');
        return [tableName, 'phase', vars, rangeKey, Math.round(maxPoints), version].join('\u001e');
    }

    _roundedRangeKey(value) {
        return Number.isFinite(value) ? Number(value).toPrecision(15) : String(value);
    }

    _rememberRangeCache(key, value) {
        this._rangeCache.set(key, value);
        while (this._rangeCache.size > 24) {
            const first = this._rangeCache.keys().next().value;
            this._rangeCache.delete(first);
        }
    }

    _rememberPhaseCache(key, value) {
        this._phaseCache.set(key, value);
        while (this._phaseCache.size > 12) {
            const first = this._phaseCache.keys().next().value;
            this._phaseCache.delete(first);
        }
    }

    _clearRangeCacheForTable(tableName) {
        if (!tableName) return;
        if (this._correlationCache?.size) {
            for (const key of [...this._correlationCache.keys()]) {
                if (String(key).startsWith(tableName + '')) this._correlationCache.delete(key);
            }
        }
        if (this._regressionCache?.size) {
            for (const key of [...this._regressionCache.keys()]) {
                if (String(key).startsWith(tableName)) this._regressionCache.delete(key);
            }
        }
        if (this._rangeCache?.size) {
            for (const key of [...this._rangeCache.keys()]) {
                if (String(key).startsWith(`${tableName}\u001e`)) this._rangeCache.delete(key);
            }
        }
        if (this._phaseCache?.size) {
            for (const key of [...this._phaseCache.keys()]) {
                if (String(key).startsWith(`${tableName}\u001e`)) this._phaseCache.delete(key);
            }
        }
        if (this._temporalProfileCache?.size) {
            for (const key of [...this._temporalProfileCache.keys()]) {
                if (String(key).startsWith(`${tableName}\u001e`)) this._temporalProfileCache.delete(key);
            }
        }
    }

    /**
     * Pull a window of raw source samples (no bucket aggregation, no
     * decimation) around a reference time, for operations that need exact
     * data points: cursor "next sample", "next extremum", "next zero
     * crossing", etc.
     *
     * Returns `{times: Float64Array, values: Float64Array}` already sorted
     * ascending by time. Up to `maxRows` samples, biased toward `direction`:
     *
     *  - `direction: 'next'` → `contextRows` samples ≤ fromX plus the next
     *    `maxRows - contextRows` samples > fromX.
     *  - `direction: 'prev'` → `contextRows` samples ≥ fromX plus the
     *    previous `maxRows - contextRows` samples < fromX.
     *
     * The context tail ensures the JS algorithms (which need a left/right
     * neighbour to confirm a local extremum) have something to look at.
     */
    async fetchSourceWindow(legacyData, varName, fromX, direction = 'next', maxRows = 50000, contextRows = 32, { signal = null } = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('fetchSourceWindow: data is not DuckDB-backed (eager mode)');
        const variable = legacyData.variables?.[varName];
        if (!variable) throw new Error(`fetchSourceWindow: unknown variable "${varName}"`);
        const timeCol = meta.timeColumn;
        const escTime = timeCol.replace(/"/g, '""');
        const tableName = this._fromSql(legacyData, [variable]);
        const valueExpr = this._valueExpressionSql(variable, varName, { castDouble: true });
        const lit = (v) => this._numericLiteral(v);
        const timeKind = legacyData?.metadata?.timeKind;
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);

        if (!Number.isFinite(fromX)) {
            return { times: new Float64Array(0), values: new Float64Array(0) };
        }

        const dataRows = Math.max(1, maxRows - contextRows);
        const orderByT = tExpr;

        if (meta.generatedTime) {
            const sql = direction === 'prev'
                ? `
                    WITH numbered AS (
                        SELECT (ROW_NUMBER() OVER () - 1)::DOUBLE AS t,
                               ${valueExpr} AS v
                        FROM ${tableName}
                    )
                    SELECT * FROM (
                        SELECT t, v
                        FROM numbered
                        WHERE t < ${lit(fromX)}
                        ORDER BY t DESC
                        LIMIT ${dataRows}
                    )
                    UNION ALL
                    SELECT * FROM (
                        SELECT t, v
                        FROM numbered
                        WHERE t >= ${lit(fromX)}
                        ORDER BY t ASC
                        LIMIT ${contextRows}
                    )
                    ORDER BY t ASC;
                `
                : `
                    WITH numbered AS (
                        SELECT (ROW_NUMBER() OVER () - 1)::DOUBLE AS t,
                               ${valueExpr} AS v
                        FROM ${tableName}
                    )
                    SELECT * FROM (
                        SELECT t, v
                        FROM numbered
                        WHERE t <= ${lit(fromX)}
                        ORDER BY t DESC
                        LIMIT ${contextRows}
                    )
                    UNION ALL
                    SELECT * FROM (
                        SELECT t, v
                        FROM numbered
                        WHERE t > ${lit(fromX)}
                        ORDER BY t ASC
                        LIMIT ${dataRows}
                    )
                    ORDER BY t ASC;
                `;
            const result = await this._interactiveQuery(sql, { signal });
            return {
                times: this._extractColumnAsFloat64(result, 0, 'DOUBLE'),
                values: this._extractColumnAsFloat64(result, 1, 'DOUBLE'),
            };
        }

        const sql = direction === 'prev'
            ? `
                SELECT * FROM (
                    SELECT ${tExpr} AS t, ${valueExpr} AS v
                    FROM ${tableName}
                    WHERE ${tExpr} < ${lit(fromX)}
                    ORDER BY ${orderByT} DESC
                    LIMIT ${dataRows}
                )
                UNION ALL
                SELECT * FROM (
                    SELECT ${tExpr} AS t, ${valueExpr} AS v
                    FROM ${tableName}
                    WHERE ${tExpr} >= ${lit(fromX)}
                    ORDER BY ${orderByT} ASC
                    LIMIT ${contextRows}
                )
                ORDER BY t ASC;
            `
            : `
                SELECT * FROM (
                    SELECT ${tExpr} AS t, ${valueExpr} AS v
                    FROM ${tableName}
                    WHERE ${tExpr} <= ${lit(fromX)}
                    ORDER BY ${orderByT} DESC
                    LIMIT ${contextRows}
                )
                UNION ALL
                SELECT * FROM (
                    SELECT ${tExpr} AS t, ${valueExpr} AS v
                    FROM ${tableName}
                    WHERE ${tExpr} > ${lit(fromX)}
                    ORDER BY ${orderByT} ASC
                    LIMIT ${dataRows}
                )
                ORDER BY t ASC;
            `;

        const result = await this._interactiveQuery(sql, { signal });
        return {
            times: this._extractColumnAsFloat64(result, 0, 'DOUBLE'),
            values: this._extractColumnAsFloat64(result, 1, 'DOUBLE'),
        };
    }

    async countOutOfBounds(legacyData, varName, params = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('countOutOfBounds: data is not DuckDB-backed (eager mode)');
        const variable = legacyData.variables?.[varName];
        if (!variable) throw new Error(`countOutOfBounds: unknown variable "${varName}"`);
        const base = this._numericColumnSql(variable, this._quoteIdent(variable._duckdbCol || varName));
        const predicate = this._boundsPredicateSql(base, params);
        if (!predicate) throw new Error('countOutOfBounds: missing finite bounds');
        const timeCol = meta.timeColumn;
        const escTime = timeCol.replace(/"/g, '""');
        const timeKind = legacyData?.metadata?.timeKind;
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);
        const validTimeWhere = meta.generatedTime ? 'TRUE' : `${tExpr} IS NOT NULL`;
        const result = await this._interactiveQuery(`
            SELECT COUNT(*)::BIGINT AS n
            FROM ${meta.tableName}
            WHERE ${validTimeWhere}
              AND ${base} IS NOT NULL
              AND NOT (${predicate});
        `);
        return Number(result.getChild('n')?.get(0) ?? 0);
    }

    // ─── Statistics for the lazy Data Tools (src/data/lazy-tool-sql.js) ──────
    //
    // A tool that needs the whole series before it can write one sample — the
    // quartiles of an IQR filter, the fit of a detrend — gets it here, from
    // aggregate queries that stream the file and hold nothing of it.

    // FROM and WHERE for a pass over one variable's values: the rows every lazy
    // query serves, with the windows the variable is built on.
    _valuePassSql(legacyData, variable, varName, extraWindows = []) {
        return this.passSql(legacyData, [variable, { _duckdbWindows: extraWindows }],
            this._valueExpressionSql(variable, varName, { castDouble: true }));
    }

    // The same for any expression `value`, reading the window columns the
    // `variables` carry.
    passSql(legacyData, variables, value) {
        const tExpr = this.timeValueSql(legacyData);
        return {
            from: this._fromSql(legacyData, variables),
            valid: tExpr ? `(${tExpr}) IS NOT NULL` : 'TRUE',
            value,
        };
    }

    // One row of aggregates over the rows of a pass; numbers come back as
    // numbers, NULL as NaN.
    async aggregateOver(pass, selectSql, { signal } = {}) {
        const rows = this._arrowRowsToObjects(await this._interactiveQuery(
            `SELECT ${selectSql} FROM ${pass.from} WHERE ${pass.valid}`, { signal }));
        return Object.fromEntries(Object.entries(rows[0] || {}).map(([key, value]) => [
            key, value === null || value === undefined ? NaN : Number(value),
        ]));
    }

    // The first and last time of the rows inside a source range (the file's
    // own time units, as _phaseSourceTimeRange gives it), over every row: the
    // ends of a lazy file's axis once a crop leaves its first and last rows
    // out. [NaN, NaN] when no row is inside; null when there is no axis.
    async timeExtentOver(legacyData, sourceRange, { signal } = {}) {
        const tExpr = this.timeValueSql(legacyData);
        if (!tExpr) return null;
        const pass = { from: this._fromSql(legacyData, []), valid: this._phaseWhereSql(`(${tExpr})`, sourceRange) };
        const { lo, hi } = await this.aggregateOver(pass, `MIN(${tExpr})::DOUBLE AS lo, MAX(${tExpr})::DOUBLE AS hi`, { signal });
        return [lo, hi];
    }

    // The time axis as SQL, with the window columns it needs: a generated axis
    // is the row number, which is a window. Null when there is no axis.
    timeSqlWithWindows(legacyData) {
        const meta = legacyData?._duckdb;
        if (!meta) return null;
        if (meta.generatedTime) {
            const rowIndex = rowIndexWindow();
            return { sql: quoteIdent(rowIndex.column), windows: [rowIndex] };
        }
        const sql = this.timeValueSql(legacyData);
        return sql ? { sql, windows: [] } : null;
    }

    /**
     * Exact order statistics of a variable's finite values, without sorting
     * the file: rank r (0-based) of the ascending finite values, for each r in
     * `ranks`. quantile_cont() would do it in one query but keeps every value
     * of the column in memory — the one thing the lazy path exists to avoid.
     * `ranks` may be a function of the count of finite values.
     *
     * Instead the range is cut into `bins` buckets, one GROUP BY pass counts
     * them, and only the bucket holding a wanted rank is looked at again; once a
     * bucket is down to `fetchLimit` values those are fetched and sorted here.
     * A few passes over the file, each a plain streaming aggregate.
     *
     * @returns {Promise<{ n: number, values: Map<number, number> }>}
     */
    async exactOrderStatistics(legacyData, varName, ranks = [], options = {}) {
        const variable = legacyData?.variables?.[varName];
        if (!legacyData?._duckdb || !variable) throw new Error(`exactOrderStatistics: unknown variable "${varName}"`);
        return this.exactOrderStatisticsOver(this._valuePassSql(legacyData, variable, varName), ranks, options);
    }

    // exactOrderStatistics over any pass (see passSql).
    async exactOrderStatisticsOver(pass, ranks = [], { bins = 1024, fetchLimit = 1 << 20, signal } = {}) {
        const { from, valid, value } = pass;
        const lit = doubleLiteral;
        const query = async (sql) => this._arrowRowsToObjects(await this._interactiveQuery(sql, { signal }));
        const num = (v) => (v === null || v === undefined ? NaN : Number(v));
        const base = `SELECT ${value} AS y FROM ${from} WHERE ${valid}`;
        const finite = `isfinite(y)`;

        const [total] = await query(`SELECT COUNT(*)::BIGINT AS n, MIN(y) AS lo, MAX(y) AS hi FROM (${base}) WHERE ${finite}`);
        const n = num(total?.n) || 0;
        const values = new Map();
        const asked = typeof ranks === 'function' ? ranks(n) : ranks;
        const wanted = [...new Set(asked)].filter(r => Number.isInteger(r) && r >= 0 && r < n).sort((a, b) => a - b);
        if (!wanted.length) return { n, values };

        // A group is a slice [lo, hi] of the values with `below` values under it,
        // selected by `filter`, whose `count` values include some wanted ranks.
        // Each pass settles or narrows every group at once: one query for the
        // groups small enough to fetch, one for those still to be cut.
        let groups = [{ filter: finite, below: 0, count: n, lo: num(total.lo), hi: num(total.hi), ranks: wanted }];
        const tagged = (list) => {
            const cases = list.map((group, g) => `WHEN ${group.filter} THEN ${g}`).join(' ');
            return `SELECT y, (CASE ${cases} END)::DOUBLE AS g FROM (${base}) WHERE ${list.map(group => `(${group.filter})`).join(' OR ')}`;
        };
        for (let pass = 0; groups.length && pass < 16; pass++) {
            const toFetch = [];
            const toCut = [];
            for (const group of groups) {
                if (group.lo === group.hi) {
                    for (const r of group.ranks) values.set(r, group.lo);
                    continue;
                }
                // Width from the halves: hi − lo itself overflows for ±1e308.
                group.width = group.hi / bins - group.lo / bins;
                if (group.count <= fetchLimit || !(group.width > 0) || !Number.isFinite(group.width)) toFetch.push(group);
                else toCut.push(group);
            }
            if (toFetch.length) {
                const result = await this._interactiveQuery(tagged(toFetch), { signal });
                const ys = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
                const gs = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
                toFetch.forEach((group, g) => {
                    const sorted = ys.filter((_, i) => gs[i] === g).sort();
                    for (const r of group.ranks) values.set(r, sorted[r - group.below]);
                });
            }
            const next = [];
            if (toCut.length) {
                const bucketOf = (group) => `LEAST(${bins - 1}, GREATEST(0, FLOOR((y - ${lit(group.lo)}) / ${lit(group.width)})))::BIGINT`;
                const bucket = `CASE g ${toCut.map((group, g) => `WHEN ${g} THEN ${bucketOf(group)}`).join(' ')} END`;
                const rows = await query(`
                    SELECT g, ${bucket} AS b, COUNT(*)::BIGINT AS n, MIN(y) AS lo, MAX(y) AS hi
                    FROM (${tagged(toCut)})
                    GROUP BY g, b ORDER BY g, b`);
                toCut.forEach((group, g) => {
                    let below = group.below;
                    for (const row of rows.filter(r => num(r.g) === g)) {
                        const count = num(row.n);
                        const inside = group.ranks.filter(r => r >= below && r < below + count);
                        if (inside.length) {
                            next.push({
                                filter: `${group.filter} AND ${bucketOf(group)} = ${Math.round(num(row.b))}`,
                                below,
                                count,
                                lo: num(row.lo),
                                hi: num(row.hi),
                                ranks: inside,
                            });
                        }
                        below += count;
                    }
                });
            }
            groups = next;
        }
        if (groups.length) throw new Error('exactOrderStatistics: did not converge');
        return { n, values };
    }

    // How many finite values fall outside [low, high] — the samples an IQR
    // filter removes.
    async countOutsideRange(legacyData, varName, low, high, { signal } = {}) {
        const variable = legacyData?.variables?.[varName];
        const { from, valid, value } = this._valuePassSql(legacyData, variable, varName);
        const lit = doubleLiteral;
        const [row] = this._arrowRowsToObjects(await this._interactiveQuery(`
            SELECT COUNT(*)::BIGINT AS n FROM (SELECT ${value} AS y FROM ${from} WHERE ${valid})
            WHERE isfinite(y) AND (y < ${lit(low)} OR y > ${lit(high)})`, { signal }));
        return Number(row?.n ?? 0);
    }

    // The first finite value in row order (first-sample detrend). LIMIT with no
    // ORDER BY returns rows in the file's order — DuckDB preserves insertion
    // order unless told not to — and stops reading at the first one.
    async firstFiniteValue(legacyData, varName, { signal } = {}) {
        const variable = legacyData?.variables?.[varName];
        const { from, valid, value } = this._valuePassSql(legacyData, variable, varName);
        const result = await this._interactiveQuery(`
            SELECT y FROM (SELECT ${value} AS y FROM ${from} WHERE ${valid}) WHERE isfinite(y) LIMIT 1`, { signal });
        const column = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
        return column.length ? column[0] : NaN;
    }

    /**
     * The sums a polynomial detrend solves, over the samples whose value and
     * abscissa are both finite: first the abscissa's range (to centre and
     * scale it exactly as the kernel does), then Σuᵖ and Σuᵖ·y.
     *
     * @param {string} xSql the abscissa: the time axis, or a row-index window
     * @param {Array} xWindows window columns `xSql` reads
     * @param {(min: number, max: number) => { mid: number, half: number }} scale
     * @param {(fitPoints: number) => number} orderFor the order to fit
     */
    async detrendSums(legacyData, varName, { xSql, xWindows = [], scale, orderFor, signal }) {
        const variable = legacyData?.variables?.[varName];
        const { from, valid, value } = this._valuePassSql(legacyData, variable, varName, xWindows);
        const lit = doubleLiteral;
        const points = `SELECT ${value} AS y, (${xSql})::DOUBLE AS x FROM ${from} WHERE ${valid}`;
        const query = async (sql) => this._arrowRowsToObjects(await this._interactiveQuery(sql, { signal }));
        const [range] = await query(`
            SELECT COUNT(*)::BIGINT AS n, MIN(x) AS lo, MAX(x) AS hi
            FROM (${points}) WHERE isfinite(y) AND isfinite(x)`);
        const fitPoints = Number(range?.n ?? 0);
        if (!fitPoints) return { fitPoints, min: NaN, max: NaN, order: 0, powerSums: [], rhs: [] };
        const min = Number(range.lo);
        const max = Number(range.hi);
        const { mid, half } = scale(min, max);
        const order = orderFor(fitPoints);
        // uᵖ as the kernel builds it: 1, then one more factor of u each step.
        const powers = [];
        let power = 'CAST(1 AS DOUBLE)';
        for (let p = 0; p <= 2 * order; p++) {
            powers.push(power);
            power = `(${power} * u)`;
        }
        // fsum: compensated summation. The kernel adds in row order; no SQL
        // aggregate promises an order, so the sums agree to rounding, not bit
        // for bit (checked in scripts/test-lazy-data-tools.mjs).
        const select = [
            ...powers.map((sql, p) => `fsum(${sql}) AS s${p}`),
            ...powers.slice(0, order + 1).map((sql, p) => `fsum(${sql} * y) AS r${p}`),
        ].join(', ');
        const [sums] = await query(`
            SELECT ${select}
            FROM (SELECT y, (x - ${lit(mid)}) / ${lit(half)} AS u FROM (${points}) WHERE isfinite(y) AND isfinite(x))`);
        return {
            fitPoints,
            min,
            max,
            order,
            powerSums: powers.map((_, p) => Number(sums[`s${p}`])),
            rhs: powers.slice(0, order + 1).map((_, p) => Number(sums[`r${p}`])),
        };
    }

    /**
     * Rows a log axis cannot draw, counted over the whole table (the overview in
     * memory is only a sample). Each item counts the rows where every `finite`
     * variable is finite and at least one `nonPositive` variable is ≤ 0, with
     * gain, per-variable sign and offset applied as the plot applies them
     * (transformed = raw · gain · sign + yOffset). Returns one count per item.
     */
    async countNonPositiveRows(legacyData, items, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('countNonPositiveRows: data is not DuckDB-backed (eager mode)');
        const list = Array.isArray(items) ? items : [];
        if (!list.length) return [];
        const gain = Number.isFinite(Number(options.gain)) ? Number(options.gain) : 1;
        const yOffset = Number.isFinite(Number(options.yOffset)) ? Number(options.yOffset) : 0;
        const oLit = this._numericLiteral(yOffset);
        const valueExpr = ({ name, sign }) => {
            const variable = legacyData.variables?.[name];
            if (!variable) throw new Error(`countNonPositiveRows: unknown variable "${name}"`);
            const gLit = this._numericLiteral(gain * (sign < 0 ? -1 : 1));
            return `(${this._valueExpressionSql(variable, name, { castDouble: true })} * ${gLit} + ${oLit})`;
        };
        const isFinite = (e) => `(${e} IS NOT NULL AND NOT isnan(${e}) AND NOT isinf(${e}))`;
        const cols = list.map((item, i) => {
            const finite = (item.finite || []).map(v => isFinite(valueExpr(v))).join(' AND ') || 'TRUE';
            const nonPositive = (item.nonPositive || []).map(v => `${valueExpr(v)} <= 0`).join(' OR ') || 'FALSE';
            return `COALESCE(SUM(CASE WHEN ${finite} AND (${nonPositive}) THEN 1 ELSE 0 END), 0)::BIGINT AS c${i}`;
        }).join(',\n                   ');
        const names = list.flatMap(item => [...(item.finite || []), ...(item.nonPositive || [])].map(v => v.name));
        const result = await this._interactiveQuery(`
            SELECT ${cols}
            FROM ${this._fromSql(legacyData, names.map(name => legacyData.variables?.[name]))};
        `);
        return list.map((_, i) => Number(result.getChild(`c${i}`)?.get(0) ?? 0));
    }

    async refreshOverview(legacyData) {
        const meta = legacyData?._duckdb;
        if (!meta) return;
        const timeName = legacyData.metadata?.timeName;
        const timeVar = timeName ? legacyData.variables?.[timeName] : null;
        const varNames = Object.entries(legacyData.variables || {})
            .filter(([, variable]) => {
                if (!variable || variable.kind === 'abscissa' || variable.kind === 'parameter') return false;
                // A 0/1 signal is refreshed with the rest: left out, its overview
                // kept the old instants while the time axis took the new ones.
                if (variable.dataType === 'string') return false;
                return this.hasSqlValue(variable);
            })
            .map(([name]) => name);
        if (!timeVar || !varNames.length) return;
        const currentTime = timeVar.data || [];
        const t0 = Number.isFinite(Number(legacyData.metadata?.timeStart))
            ? Number(legacyData.metadata.timeStart)
            : Number(currentTime[0]);
        const t1 = Number.isFinite(Number(legacyData.metadata?.timeEnd))
            ? Number(legacyData.metadata.timeEnd)
            : Number(currentTime[currentTime.length - 1]);
        if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return;
        const target = Math.max(2, Math.round(Number(meta.overviewPoints) || currentTime.length || 10000));
        this._clearRangeCacheForTable(meta.tableName);
        const result = await this.getColumnsRange(legacyData, varNames, t0, t1, target);
        timeVar.data = result.x;
        for (const name of varNames) {
            const values = result.yByVar?.get(name);
            if (values) legacyData.variables[name].data = values;
        }
    }

    async cancelActiveQuery() {
        return this._cancelInteractiveQuery(this._activeInteractiveQuery);
    }

    async _cancelInteractiveQuery(active) {
        if (!active) return false;
        active.cancelled = true;
        const tasks = [];
        if (active?.reader?.cancel) {
            tasks.push(Promise.resolve().then(() => active.reader.cancel()).catch(() => null));
        }
        // cancelSent is connection-wide, so only use it while this request is
        // still the one executing on the serialized connection.
        if (this._activeInteractiveQuery === active && this._conn?.cancelSent) {
            tasks.push(Promise.resolve().then(() => this._conn.cancelSent()).catch(() => null));
        }
        if (!tasks.length) return false;
        await Promise.allSettled(tasks);
        return true;
    }

    async _withConnectionLock(run) {
        const previous = this._connectionQueue || Promise.resolve();
        let release;
        const current = new Promise(resolve => { release = resolve; });
        this._connectionQueue = previous.catch(() => null).then(() => current);
        await previous.catch(() => null);
        try {
            return await run();
        } finally {
            release();
        }
    }

    _queryAbortError() {
        const err = new Error('DuckDB query cancelled');
        err.name = 'AbortError';
        return err;
    }

    /**
     * One query that several callers may ask for at once — two panels with
     * the same analysis of the same file, or a run and the run that
     * supersedes it with the same settings — is run once: the first ask
     * starts it (`start`, handed the query's own signal), later asks with the
     * same `key` wait on it, and its result stays in `cache` under `key`.
     *
     * Each caller's `signal` lets go of that caller alone, at once, with an
     * AbortError. The query itself is interrupted only when every caller that
     * waits on it has let go, so a panel that moves on to a newer request does
     * not kill a query another panel still waits for (#384). A caller without
     * a signal holds the query to its end. With no key, nothing is shared:
     * the query carries the caller's signal.
     */
    _sharedQuery(cache, key, signal, start, { limit = Infinity } = {}) {
        if (signal?.aborted) return Promise.reject(this._queryAbortError());
        if (!key) return Promise.resolve().then(() => start(signal));
        let promise = cache.get(key);
        if (promise !== undefined && !(promise instanceof Promise)) return Promise.resolve(promise);
        let shared = promise ? this._sharedQueries.get(promise) : null;
        if (!shared) {
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            promise = (async () => start(controller?.signal || null))();
            shared = { controller, waiters: 0 };
            this._sharedQueries.set(promise, shared);
            cache.set(key, promise);
            while (cache.size > limit) cache.delete(cache.keys().next().value);
            // Kept under its key once it is in; forgotten if it fails. A key
            // dropped meanwhile (the cache cleared for new data) stays dropped.
            promise.then(
                (result) => { if (cache.get(key) === promise) cache.set(key, result); },
                () => { if (cache.get(key) === promise) cache.delete(key); },
            );
        }
        shared.waiters += 1;
        return new Promise((resolve, reject) => {
            let waiting = true;
            const leave = () => {
                waiting = false;
                shared.waiters -= 1;
                signal?.removeEventListener?.('abort', onAbort);
            };
            const onAbort = () => {
                if (!waiting) return;
                leave();
                reject(this._queryAbortError());
                if (shared.waiters > 0) return;
                // Nobody waits for it any more: stop it, and let the next ask
                // with the same key start afresh rather than join a query that
                // is being interrupted.
                if (cache.get(key) === promise) cache.delete(key);
                shared.controller?.abort();
            };
            signal?.addEventListener?.('abort', onAbort, { once: true });
            promise.then(
                (value) => { if (waiting) { leave(); resolve(value); } },
                (error) => { if (waiting) { leave(); reject(error); } },
            );
        });
    }

    async _interactiveQuery(sql, options = {}) {
        const signal = options?.signal;
        if (signal?.aborted) throw this._queryAbortError();
        return this._withConnectionLock(() => {
            // A stale viewport request can spend time waiting behind a query.
            // Re-check here so it never starts a full-file scan after its turn
            // finally reaches the connection.
            if (signal?.aborted) throw this._queryAbortError();
            return this._interactiveQueryUnlocked(sql, { signal, keepSchema: options?.keepSchema === true });
        });
    }

    async _interactiveQueryUnlocked(sql, options = {}) {
        await this.init();
        const signal = options?.signal;
        const keepSchema = options?.keepSchema === true;
        // From the send to the last row read, no other statement may run on the
        // connection: it would empty this result (serializeStatements).
        const exclusive = this._conn.exclusive || (run => run());
        return exclusive(() => this._readStatement(sql, { signal, keepSchema }));
    }

    async _readStatement(sql, { signal, keepSchema }) {
        if (signal?.aborted) throw this._queryAbortError();
        const active = { cancelled: false, reader: null };
        this._activeInteractiveQuery = active;
        const abort = () => { void this._cancelInteractiveQuery(active); };
        signal?.addEventListener?.('abort', abort, { once: true });
        const t0 = this._now();
        try {
            const reader = await this._conn.send(sql);
            const t1 = this._now();
            active.reader = reader;
            if (active.cancelled || signal?.aborted) {
                await this._cancelInteractiveQuery(active);
                throw this._queryAbortError();
            }
            const batches = await reader.readAll();
            const t2 = this._now();
            if (active.cancelled) {
                throw this._queryAbortError();
            }
            // keepSchema: a result with no rows has no batches, and a table
            // built from none has no columns either. Callers that read the
            // column names off the result need the reader's schema.
            const table = keepSchema && reader.schema
                ? new arrow.Table(reader.schema, batches)
                : new arrow.Table(batches);
            table._omvPerf = {
                sendMs: this._roundMs(t1 - t0),
                readMs: this._roundMs(t2 - t1),
                totalMs: this._roundMs(t2 - t0),
            };
            return table;
        } catch (err) {
            // DuckDB answers an interrupt with an error of its own ("INTERRUPT
            // Error: Interrupted!"), and Arrow trips on a reader cancelled under
            // a pending read. The query was stopped, by its signal or by
            // cancelActiveQuery: say that, as _streamSql does, so every caller
            // sees the same AbortError for an abort (#384).
            if ((active.cancelled || signal?.aborted) && err?.name !== 'AbortError') throw this._queryAbortError();
            throw err;
        } finally {
            signal?.removeEventListener?.('abort', abort);
            if (this._activeInteractiveQuery === active) {
                this._activeInteractiveQuery = null;
            }
        }
    }

    _now() {
        return globalThis.performance?.now?.() ?? Date.now();
    }

    _roundMs(value) {
        return Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
    }

    _numericLiteral(value) {
        if (Number.isFinite(value)) return String(value);
        // For datetime (Unix ms) inputs, also numeric. Bail to a safe sentinel
        // that the BETWEEN clause will exclude.
        return 'NULL';
    }

    async _loadIntoLegacy(handle, tableName, { lazy, overviewPoints, format, csvProfile = null, signal = null }) {
        const escapedHandle = handle.replace(/'/g, "''");
        // With a signal, the statements that scan the file are sent rather than
        // queried, so the loading overlay's Cancel interrupts them. conn.query()
        // cannot be interrupted: Cancel used to sit on "Cancelling…" until
        // DuckDB had read the whole file anyway (tens of seconds for a large
        // CSV), the same trap the Parquet conversion fell into before.
        const query = (sql) => (signal
            ? this._interactiveQuery(sql, { signal, keepSchema: true })
            : this._conn.query(sql));
        // The rows the reader cannot split into the header's columns are
        // dropped (ignore_errors) and, for the first pass, kept in a rejects
        // table, to be counted and said (_countCsvRejects). A view keeps no
        // rejects past the load: every later query would add to them.
        const rejectsTable = format === 'csv' && csvProfile ? `${tableName}_rejects` : null;
        const readExprFor = (rejects) => (format === 'parquet'
            ? `read_parquet('${escapedHandle}')`
            : this._csvReadExpr(escapedHandle, csvProfile, { rejectsTable: rejects }));
        const readWhere = format === 'csv' ? this._csvRowFilterSql(csvProfile) : '';
        const sourceFor = (rejects) => (readWhere
            ? `(SELECT * FROM ${readExprFor(rejects)} WHERE ${readWhere})`
            : readExprFor(rejects));
        const sourceExpr = sourceFor(rejectsTable);
        if (rejectsTable) {
            // A table left by an earlier load under the same name would add its rows.
            await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(rejectsTable)}`);
            await this._conn.query(`DROP TABLE IF EXISTS ${quoteIdent(`${rejectsTable}_scan`)}`);
        }
        let viewMode = false;

        if (format === 'csv' && csvProfile?.delimiter === 'whitespace') {
            throw new Error('DuckDB CSV path does not yet support variable-width whitespace delimiters.');
        }

        // Lazy mode: use VIEW from the start. CREATE TABLE materializes the
        // full CSV/Parquet into DuckDB's WASM heap first, which is exactly
        // what large-file mode is trying to avoid.
        if (lazy) {
            await query(`CREATE OR REPLACE VIEW ${tableName} AS SELECT * FROM ${sourceExpr}`);
            viewMode = true;
        } else {
            try {
                // Temporary: with the database in OPFS a table written here
                // would go through the disk, for rows read once and dropped.
                const temporary = this.storage.kind === 'opfs' ? 'TEMP ' : '';
                await query(`CREATE ${temporary}TABLE ${tableName} AS SELECT * FROM ${sourceExpr}`);
            } catch (err) {
                if (err?.name === 'AbortError') throw err;
                const msg = String(err?.message || err);
                const isOom = /malloc|out of memory|memory|allocation/i.test(msg);
                if (!lazy || !isOom) {
                    throw new Error(`DuckDB read failed: ${msg}`);
                }
                // Lazy + OOM (large file): fall back to a VIEW so we never
                // materialize the full dataset. Each query re-reads from the
                // file (with projection / predicate pushdown).
                await this._conn.query(`CREATE OR REPLACE VIEW ${tableName} AS SELECT * FROM ${sourceExpr}`);
                viewMode = true;
            }
        }

        const schemaResult = await this._conn.query(`DESCRIBE ${tableName}`);
        const schema = this._arrowRowsToObjects(schemaResult);
        const columnNames = schema.map(s => s.column_name);
        const columnTypes = schema.map(s => String(s.column_type || '').toUpperCase());
        const pandasPaths = format === 'parquet'
            ? await this._parquetPandasColumnPaths(escapedHandle)
            : new Map();

        const timeInfo = this._timeInfoFromProfile(columnNames, columnTypes, csvProfile)
            || this._timeInfoFromDuckDbSchema(columnNames, columnTypes);
        if (!timeInfo) {
            throw new Error('DuckDB: no suitable time column detected; falling back.');
        }

        const timeAlias = '__omv_time';
        const escTimeAlias = timeAlias.replace(/"/g, '""');
        const validTimeWhere = timeInfo.generated ? 'TRUE' : `${timeInfo.sql} IS NOT NULL`;

        // One pass over the file before the projection is written: the row
        // count, the time range, and the type of every column the reader left
        // on auto — it is the projection that casts, so the types come first
        // (_scanCsvLoad).
        const scanned = await this._scanCsvLoad(tableName, csvProfile, columnNames, timeInfo, validTimeWhere, query, { format });
        const rejectedRows = rejectsTable ? await this._countCsvRejects(rejectsTable) : null;
        if (rejectsTable && viewMode) {
            await this._conn.query(`CREATE OR REPLACE VIEW ${tableName} AS SELECT * FROM ${sourceFor(null)}`);
        }
        const projection = this._projectionSql(columnNames, timeInfo, csvProfile);

        // The file's row count as the lazy queries use it (a row-number axis
        // counts every row, with a time or without) is not the scan's count of
        // the rows with a time: a view stays uncounted until a query needs it
        // (_currentDuckDbRowCount), as before. The scan's count is the number
        // of timesteps, which the metadata reports below.
        let totalRows = viewMode ? undefined : scanned?.rows;
        let dataSql;
        if (!viewMode) {
            if (totalRows === undefined) {
                // The scan failed, and the count it carried is not optional here.
                const countResult = await query(`SELECT COUNT(*)::BIGINT AS n FROM ${tableName} WHERE ${validTimeWhere}`);
                const countCol = countResult.getChildAt(0) || countResult.getChild('n');
                totalRows = Number(countCol?.get(0) ?? 0);
            }
            if (format === 'csv' && totalRows <= 0) {
                throw new Error('DuckDB CSV profile produced no valid time rows; falling back.');
            }
            // Rows at the same instant keep the file's order, as the in-memory
            // reader's stable sort keeps it: rowid is the row's position in the
            // table, which CREATE TABLE AS filled in the file's order.
            dataSql = (!lazy || totalRows <= overviewPoints)
                ? `SELECT ${projection} FROM ${tableName} WHERE ${validTimeWhere} ORDER BY "${escTimeAlias}" ASC NULLS LAST, rowid`
                : this._overviewSql(tableName, projection, escTimeAlias, totalRows, overviewPoints, validTimeWhere);
        } else {
            if (format === 'parquet') {
                totalRows = await this._parquetRowCountFromMetadata(escapedHandle);
            }
            // VIEW mode: skip COUNT (would re-scan the whole CSV) and use
            // streaming reservoir sampling for the initial overview.
            dataSql = `
                WITH projected AS (
                    SELECT ${projection}
                    FROM ${tableName}
                    WHERE ${validTimeWhere}
                ),
                sampled AS (
                    SELECT * FROM projected USING SAMPLE ${overviewPoints} ROWS (RESERVOIR, 42)
                )
                SELECT * FROM sampled ORDER BY "${escTimeAlias}" ASC NULLS LAST
            `;
        }
        const dataResult = await query(dataSql);
        // A table is read whole: fewer rows than were counted is a result cut
        // short, never the file. Said, so that the CSV is read again by the
        // other reader and nothing opens with rows missing.
        if (!viewMode && !lazy && Number(dataResult.numRows) !== totalRows) {
            throw new Error(`DuckDB read ${Number(dataResult.numRows)} of the ${totalRows} rows of the file.`);
        }
        // A view (every lazy file) is not counted above, so a profile that
        // reads no row with a time — an offset no clock has (+02:90), a field
        // the reader could not split — would open as an empty file instead of
        // falling back the way a table does. The overview holds a row as soon
        // as the file has one.
        if (format === 'csv' && viewMode && Number(dataResult.numRows) === 0) {
            throw new Error('DuckDB CSV profile produced no valid time rows; falling back.');
        }
        const projectedNames = dataResult.schema.fields.map(f => f.name);
        const projectedTypes = dataResult.schema.fields.map((f, i) =>
            i === 0 ? 'DOUBLE' : String(f.type || '').toUpperCase()
        );

        const legacy = this._buildLegacyFromArrow(
            dataResult,
            projectedNames,
            projectedTypes,
            0,
            totalRows,
            timeInfo,
            { format, pandasPaths, csvProfile },
        );
        if (format === 'csv') {
            legacy.metadata.skippedColumnCountRows = rejectedRows?.columnCount ?? 0;
            legacy.metadata.skippedMalformedRows = rejectedRows?.other ?? 0;
            legacy.metadata.skippedInvalidTimeRows = Number.isFinite(scanned?.invalidTime) ? scanned.invalidTime : 0;
        }

        if (viewMode) {
            // In view mode the overview is a small reservoir sample, so its
            // first/last values are not the file's true time range: the scan's
            // MIN and MAX are, and its count is the rows with a time, as in
            // whole-file mode. Null for both when the scan failed.
            if (!timeInfo.generated && scanned) {
                if (Number.isFinite(scanned.timeStart)) {
                    legacy.metadata.timeStart = scanned.timeStart;
                    // And elapsed time counts from the file's first instant, as
                    // it does in memory — not from the first row of the sample.
                    const timeVar = legacy.variables?.[legacy.metadata.timeName];
                    if (timeVar?.timeKind === 'datetime' && Number.isFinite(Number(timeVar.timeOriginMs))) {
                        timeVar.timeOriginMs = scanned.timeStart;
                        legacy.metadata.timeOriginMs = scanned.timeStart;
                    }
                }
                if (Number.isFinite(scanned.timeEnd)) legacy.metadata.timeEnd = scanned.timeEnd;
            } else if (timeInfo.generated && Number.isFinite(scanned?.rows) && scanned.rows > 0) {
                // A row-number axis: every row has a time, so the scan's count
                // IS the file's row count and the axis runs 0…N−1. Left to the
                // overview, its ends were the first and the last row the
                // sample happened to hold (#413).
                legacy.metadata.timeStart = 0;
                legacy.metadata.timeEnd = scanned.rows - 1;
            }
            legacy.metadata.numTimesteps = Number.isFinite(scanned?.rows) ? scanned.rows : null;
        }

        if (lazy) {
            legacy._duckdb = {
                source: this,
                handle,
                tableName,
                baseTableName: tableName,
                combinedViewName: null,
                appendTableName: null,
                // The file as read, before the profile's row filter: what a
                // sink's rows line up with (see _joinedRelationSql).
                readExpr: readExprFor(null),
                readWhere,
                timeColumn: timeInfo.sourceNames[0] || timeInfo.name,
                timeExprSql: timeInfo.sql,
                generatedTime: !!timeInfo.generated,
                projectionSql: projection,
                rawColumnNames: columnNames.slice(),
                rawColumnTypes: columnTypes.slice(),
                csvProfile: this._cloneCsvProfile(csvProfile),
                // A row-number axis is counted by the load scan itself (every
                // row has a time), so even a view knows its row count: the
                // axis is the file's from the first paint, with no COUNT of
                // its own (_ensureLazyRowCount).
                totalRows: totalRows === undefined && timeInfo.generated
                    && Number.isFinite(scanned?.rows) && scanned.rows > 0
                    ? scanned.rows
                    : totalRows,
                overviewPoints: totalRows
                    ? Math.min(overviewPoints, totalRows)
                    : overviewPoints,
                viewMode,
                appendRows: 0,
                appendBytes: 0,
                deltaHandles: [],
            };
        }
        return legacy;
    }

    /**
     * Fetch full-trajectory phase data from a lazy DuckDB-backed file.
     *
     * This deliberately does not reuse getColumnsRange(): phase plots need
     * aligned real rows, not time-bucket averages. The default path strides in
     * physical file order after a monotonicity guard, avoiding a full ORDER BY
     * sort that can OOM on multi-GB CSV in DuckDB-WASM.
     */
    /**
     * Exact calendar-heatmap aggregates for a lazy (DuckDB-backed) file. Never
     * uses the overview, reservoir or any viewport downsampling as a result.
     *
     * Buckets are computed with pure integer arithmetic on epoch-ms (the same
     * floored-modulo math as the JS kernel), so no date_part/timezone is
     * involved and eager/lazy parity holds by construction. All requested vars
     * share one table scan via conditional aggregates.
     *
     * Returns `{ ok, calendarMode, blocked, traces: [{ varName, cells }] }`
     * where each `cell` matches the kernel accumulator shape consumed by
     * densifyCalendarHeatmap: { columnStartMs, rowIndex, nScope, nFinite,
     * nInvalid, sum, mean, min, max }.
     *
     * `options.timeSql` is the axis the panel shows, in epoch ms, as SQL over
     * the file's rows (`{ sql, windows }`, see _calendarTimeSql): a generated
     * calendar axis (origin + row × Δt) or a numeric axis promoted to a
     * calendar is bucketed as it is displayed, the same as the rows in memory.
     * Without it the file's datetime column is the axis.
     */
    async getCalendarHeatmapAggregates(legacyData, varNames, options = {}) {
        // Cancelled with the analysis that asked (analysis-busy-methods.js).
        const signal = options?.signal || null;
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getCalendarHeatmapAggregates: data is not DuckDB-backed (eager mode)');
        const calendarMode = options.calendarMode === 'day-hour' ? 'day-hour' : 'week-day';
        // The height of a Day x hour row: asked for by hand, or counted from
        // the axis inside the query (rowStepSql below) exactly as the kernel
        // counts it in memory. A week's rows are its seven days.
        const rowStepMs = calendarMode === 'day-hour' && options.rowStepMs != null
            ? normalizeCalendarHeatmapRowStepMs(options.rowStepMs)
            : (calendarMode === 'day-hour' ? null : CALENDAR_HEATMAP_DAY_MS);
        const timeSql = this._calendarTimeSql(legacyData, options);
        if (!timeSql) {
            return { ok: false, reason: 'notDatetime', calendarMode, blocked: [], traces: [] };
        }

        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        // Only vars backed by an exact SQL column/expression are allowed; a
        // purely overview-derived series has no truthful lazy aggregate.
        const usable = [];
        const blocked = [];
        for (const item of requested) {
            if (this.hasSqlValue(item.variable)) usable.push(item);
            else blocked.push(item.varName);
        }
        if (!usable.length) return { ok: true, calendarMode, blocked, traces: [] };

        const shiftMs = Math.trunc(Number(options.timeShiftMs) || 0);
        const cropRange = this._normalizeMsRange(options.cropRange);
        const selectionRange = this._normalizeMsRange(options.selectionRange);
        const transforms = options.transforms || {};
        // The integral needs a different pipeline (ordered pairs, gap detection,
        // boundary-split trapezoids); everything else is one GROUP BY.
        const integral = options.aggregation === 'integral';

        const cacheKey = this._calendarHeatmapCacheKey(meta, usable, {
            calendarMode, shiftMs, cropRange, selectionRange, transforms, integral, timeSql, rowStepMs,
        });
        // Shared with any other caller asking the same (_sharedQuery): this
        // caller's signal lets go of it, and stops it if nobody else waits.
        return this._sharedQuery(this._heatmapCache, cacheKey, signal, (querySignal) => {
            const queryOpts = { calendarMode, rowStepMs, shiftMs, cropRange, selectionRange, transforms, blocked, timeSql, signal: querySignal };
            return integral
                ? this._queryCalendarHeatmapIntegral(meta, legacyData, usable, queryOpts)
                : this._queryCalendarHeatmapAggregates(meta, legacyData, usable, queryOpts);
        }, { limit: 16 });
    }

    /**
     * The one-row CTE that carries the height of a Day x hour row, `row_ms`.
     *
     * Given by hand, or counted here: how many inter-sample steps fit inside
     * each candidate row, and how many steps there are. The shortest candidate
     * holding at least half of them wins — the bucket the median step falls
     * in, reached with counters instead of a sort, so this and the in-memory
     * kernel (chooseCalendarHeatmapRowStepMs) always choose the same row for
     * the same rows, whatever their number. `source` is the CTE that already
     * holds the in-scope `t_ms`.
     */
    _calendarHeatmapRowStepCte(calendarMode, rowStepMs, source) {
        const auto = calendarMode === 'day-hour' && rowStepMs == null;
        const fixedCellMs = calendarMode === 'day-hour'
            ? Math.round(rowStepMs ?? CALENDAR_HEATMAP_HOUR_MS)
            : CALENDAR_HEATMAP_DAY_MS;
        // Where the height is counted it is the first candidate half the steps
        // fit in, so only the coarsest candidate can fail; where it is given,
        // the steps are counted against it directly. Same rule as the kernel's
        // calendarHeatmapSamplingIsCoarse.
        const fitSql = auto
            ? `COUNT(*) FILTER (WHERE dt > 0 AND dt <= ${CALENDAR_HEATMAP_DAY_MS})`
            : `COUNT(*) FILTER (WHERE dt > 0 AND dt <= ${fixedCellMs})`;
        const rowMsSql = auto
            ? `CASE
                         WHEN COUNT(*) FILTER (WHERE dt > 0) = 0 THEN ${CALENDAR_HEATMAP_HOUR_MS}
                         ${CALENDAR_HEATMAP_AUTO_ROW_STEPS_MS
        .map(step => `WHEN 2 * COUNT(*) FILTER (WHERE dt > 0 AND dt <= ${step}) >= COUNT(*) FILTER (WHERE dt > 0)`
                             + ` THEN ${step}`)
        .join('\n                         ')}
                         ELSE ${CALENDAR_HEATMAP_DAY_MS} END`
            : String(fixedCellMs);
        // LAG without ORDER BY reads the rows in the order the file has them,
        // which is the order the in-memory kernel walks (and the order the
        // integral's monotonicity check already relies on).
        return {
            sql: `heat_dif AS (SELECT t_ms - LAG(t_ms) OVER () AS dt FROM ${source}),
                 heat_row AS (
                     SELECT CAST(${rowMsSql} AS BIGINT) AS row_ms,
                         (COUNT(*) FILTER (WHERE dt > 0) > 0
                             AND 2 * ${fitSql} < COUNT(*) FILTER (WHERE dt > 0)) AS coarse
                     FROM heat_dif
                 )`,
        };
    }

    _normalizeMsRange(range) {
        if (!Array.isArray(range) || range.length < 2) return null;
        let [lo, hi] = range.map(Number);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
        if (lo > hi) [lo, hi] = [hi, lo];
        return [lo, hi];
    }

    _calendarHeatmapCacheKey(meta, usable, opts) {
        const tableName = meta?.tableName;
        if (!tableName) return null;
        const vars = usable
            .map(({ varName, variable }) => {
                const t = opts.transforms[varName] || {};
                return [
                    varName,
                    this._dataToolCacheToken(variable),
                    Number(t.gain ?? 1),
                    Number(t.yOffset ?? 0),
                ].join('');
            })
            .join('');
        // meta.appendRows makes any live-appended data miss a stale entry.
        return [
            tableName,
            'calheat',
            Number(meta.appendRows) || 0,
            opts.timeSql?.sql || '',
            opts.calendarMode,
            opts.rowStepMs == null ? 'auto' : String(opts.rowStepMs),
            opts.shiftMs,
            opts.cropRange ? opts.cropRange.join('_') : '',
            opts.selectionRange ? opts.selectionRange.join('_') : '',
            opts.integral ? 'integral' : 'agg',
            vars,
        ].join('');
    }

    async _queryCalendarHeatmapAggregates(meta, legacyData, usable, opts) {
        const { calendarMode, shiftMs, cropRange, selectionRange, transforms, blocked, timeSql } = opts;
        const tableName = this._fromSql(legacyData, [...usable.map(item => item.variable), { _duckdbWindows: timeSql.windows }]);
        // epoch-ms in display space (pre-shift); crop compares against this.
        const baseMsExpr = `CAST((${timeSql.sql}) AS HUGEINT)`;
        // Shifted epoch-ms drives bucketing and the selection filter.
        const tExpr = shiftMs ? `(${baseMsExpr} + ${shiftMs})` : baseMsExpr;

        const where = [`(${timeSql.sql}) IS NOT NULL`];
        if (cropRange) {
            where.push(`${baseMsExpr} BETWEEN ${this._numericLiteral(cropRange[0])} AND ${this._numericLiteral(cropRange[1])}`);
        }
        if (selectionRange) {
            where.push(`${tExpr} BETWEEN ${this._numericLiteral(selectionRange[0])} AND ${this._numericLiteral(selectionRange[1])}`);
        }

        const dayStart = `(t_ms - (((t_ms % 86400000) + 86400000) % 86400000))`;
        // Integer arithmetic throughout: the offset into the day is exact, so
        // the row index is the same whole number the kernel computes.
        const dayOffset = `(t_ms - ${dayStart})`;
        const colRowSql = calendarMode === 'day-hour'
            ? `${dayStart} AS col_start,
               ((${dayOffset} - ((${dayOffset}) % row_ms)) / row_ms) AS row_idx`
            : `(${dayStart} - (((((${dayStart}) / 86400000) + 3) % 7 + 7) % 7) * 86400000) AS col_start,
               (((((${dayStart}) / 86400000) + 3) % 7 + 7) % 7 + 1) AS row_idx`;
        const rowStepCte = this._calendarHeatmapRowStepCte(calendarMode, opts.rowStepMs, 'base');

        const valueSelect = usable.map(({ variable, varName }, index) => {
            const t = transforms[varName] || {};
            const gain = Number(t.gain ?? 1);
            const yOffset = Number(t.yOffset ?? 0);
            let expr = this._valueExpressionSql(variable, varName, { castDouble: true });
            if (gain !== 1) expr = `(${expr}) * ${this._numericLiteral(gain)}`;
            if (yOffset !== 0) expr = `(${expr}) + ${this._numericLiteral(yOffset)}`;
            return `${expr} AS v${index}`;
        }).join(',\n                   ');

        const aggSelect = usable.map((_, index) => {
            const finite = `CASE WHEN v${index} IS NOT NULL AND isfinite(v${index}) THEN v${index} END`;
            return `COUNT(${finite})::BIGINT AS nf${index},
                   SUM(${finite})::DOUBLE AS s${index},
                   AVG(${finite})::DOUBLE AS a${index},
                   MIN(${finite})::DOUBLE AS mi${index},
                   MAX(${finite})::DOUBLE AS ma${index}`;
        }).join(',\n                   ');

        const sql = `
            WITH base AS (
                SELECT ${tExpr} AS t_ms,
                       ${valueSelect}
                FROM ${tableName}
                WHERE ${where.join(' AND ')}
            ),
            ${rowStepCte.sql},
            bucketed AS (
                SELECT ${colRowSql},
                       row_ms, coarse,
                       ${usable.map((_, i) => `v${i}`).join(', ')}
                FROM base, heat_row
            )
            SELECT col_start::DOUBLE AS col_start,
                   row_idx::BIGINT AS row_idx,
                   MAX(row_ms)::BIGINT AS row_ms,
                   BOOL_OR(coarse) AS coarse,
                   COUNT(*)::BIGINT AS n_scope,
                   ${aggSelect}
            FROM bucketed
            GROUP BY col_start, row_idx`;

        const result = await this._interactiveQuery(sql, { signal: opts?.signal || null });
        const rows = this._arrowRowsToObjects(result);
        // The row the query actually bucketed by, so the dense grid is built
        // on the same one (a counted height is only known once it is counted).
        const usedRowStepMs = rows.length && rows[0].row_ms != null
            ? Number(rows[0].row_ms)
            : (opts.rowStepMs ?? CALENDAR_HEATMAP_HOUR_MS);
        const samplingIsCoarse = rows.length ? rows[0].coarse === true : false;
        const traces = usable.map(({ varName }, index) => {
            const cells = [];
            for (const row of rows) {
                const nScope = Number(row.n_scope) || 0;
                const nFinite = Number(row[`nf${index}`]) || 0;
                const sum = row[`s${index}`];
                const mean = row[`a${index}`];
                const min = row[`mi${index}`];
                const max = row[`ma${index}`];
                cells.push({
                    columnStartMs: Number(row.col_start),
                    bucketStartMs: Number(row.col_start),
                    rowIndex: Number(row.row_idx),
                    nScope,
                    nFinite,
                    nInvalid: Math.max(0, nScope - nFinite),
                    sum: nFinite === 0 || sum == null ? null : Number(sum),
                    mean: nFinite === 0 || mean == null ? null : Number(mean),
                    min: nFinite === 0 || min == null ? null : Number(min),
                    max: nFinite === 0 || max == null ? null : Number(max),
                });
            }
            return { varName, cells };
        });

        return {
            ok: true,
            calendarMode,
            rowStepMs: usedRowStepMs,
            rowStepAuto: opts.rowStepMs == null && calendarMode === 'day-hour',
            samplingIsCoarse,
            blocked,
            traces,
        };
    }

    // Exact trapezoidal integral per cell for lazy files. Runs one query per var
    // (integration needs the var's own ordered finite samples): pairs consecutive
    // finite samples, drops gaps longer than 1.5x the median step, and splits
    // every kept interval at the cell boundaries via unnest(range()) so the area
    // is attributed to each hour/day it crosses. Verified cell-for-cell against
    // the JS kernel (fine + coarse sampling, gaps, week-day, pre-1970).
    async _queryCalendarHeatmapIntegral(meta, legacyData, usable, opts) {
        const { calendarMode, shiftMs, cropRange, selectionRange, transforms, blocked, timeSql } = opts;
        const tableName = this._fromSql(legacyData, [...usable.map(item => item.variable), { _duckdbWindows: timeSql.windows }]);
        // How tall a cell is. On Day x hour it is the row height — given, or
        // counted from this variable's own in-scope axis by the same rule the
        // other aggregations use, so both land on the same grid. Read as a
        // one-row scalar so every boundary below splits at the real cell edge.
        const rowStepCte = this._calendarHeatmapRowStepCte(calendarMode, opts.rowStepMs, 'src');
        const cm = `(SELECT row_ms FROM heat_row)`;
        const baseMsExpr = `CAST((${timeSql.sql}) AS HUGEINT)`;
        const tExpr = shiftMs ? `(${baseMsExpr} + ${shiftMs})` : baseMsExpr;

        const where = [`(${timeSql.sql}) IS NOT NULL`];
        if (cropRange) {
            where.push(`${baseMsExpr} BETWEEN ${this._numericLiteral(cropRange[0])} AND ${this._numericLiteral(cropRange[1])}`);
        }
        if (selectionRange) {
            where.push(`${tExpr} BETWEEN ${this._numericLiteral(selectionRange[0])} AND ${this._numericLiteral(selectionRange[1])}`);
        }
        const whereSql = where.join(' AND ');

        const floorTo = (x, m) => `((${x}) - ((((${x}) % ${m}) + ${m}) % ${m}))`;
        const cellStartExpr = floorTo('t_ms', cm);
        const cellIdx = (x) => `CAST(${floorTo(x, cm)} / ${cm} AS BIGINT)`;
        // Derive (col_start, row_idx) from a cell_start already floored to cm.
        const colRowFromCellStart = calendarMode === 'day-hour'
            ? {
                col: `(cell_start - (((cell_start % 86400000) + 86400000) % 86400000))`,
                row: `((cell_start - (cell_start - (((cell_start % 86400000) + 86400000) % 86400000))) / ${cm})`,
            }
            : {
                col: `(cell_start - (((((cell_start / 86400000)) + 3) % 7 + 7) % 7) * 86400000)`,
                row: `((((cell_start / 86400000) + 3) % 7 + 7) % 7 + 1)`,
            };

        const traces = [];
        let usedRowStepMs = opts.rowStepMs ?? CALENDAR_HEATMAP_HOUR_MS;
        let samplingIsCoarse = false;
        for (const { varName, variable } of usable) {
            const t = transforms[varName] || {};
            const gain = Number(t.gain ?? 1);
            const yOffset = Number(t.yOffset ?? 0);
            let vExpr = this._valueExpressionSql(variable, varName, { castDouble: true });
            if (gain !== 1) vExpr = `(${vExpr}) * ${this._numericLiteral(gain)}`;
            if (yOffset !== 0) vExpr = `(${vExpr}) + ${this._numericLiteral(yOffset)}`;

            const sql = `
                WITH src AS (
                    SELECT ${tExpr} AS t_ms, ${vExpr} AS v
                    FROM ${tableName}
                    WHERE ${whereSql}
                ),
                ${rowStepCte.sql},
                mono AS (
                    SELECT COALESCE(SUM(CASE WHEN prev_t IS NOT NULL AND t_ms < prev_t THEN 1 ELSE 0 END), 0) AS violations
                    FROM (SELECT t_ms, LAG(t_ms) OVER () AS prev_t FROM src)
                ),
                fin AS (SELECT t_ms, v FROM src WHERE v IS NOT NULL AND isfinite(v)),
                pairs AS (
                    SELECT LAG(t_ms) OVER (ORDER BY t_ms) AS a, LAG(v) OVER (ORDER BY t_ms) AS va, t_ms AS b, v AS vb FROM fin
                ),
                med AS (SELECT median(b - a) AS m FROM pairs WHERE a IS NOT NULL AND b > a),
                intervals AS (
                    SELECT a, va, b, vb, (b - a) AS dur, ${cellIdx('a')} AS a_idx, ${cellIdx('b')} AS b_idx,
                        CASE WHEN (SELECT m FROM med) IS NULL THEN 0
                             WHEN (b - a) > 1.5 * (SELECT m FROM med) THEN 1 ELSE 0 END AS is_gap
                    FROM pairs WHERE a IS NOT NULL AND b > a
                ),
                seg0 AS (
                    SELECT a, va, b, vb, dur, is_gap, unnest(range(a_idx, b_idx + 1)) AS cell_idx FROM intervals
                ),
                seg AS (
                    SELECT is_gap, (cell_idx * ${cm}) AS cell_start,
                        greatest(a, cell_idx * ${cm}) AS s, least(b, cell_idx * ${cm} + ${cm}) AS e,
                        a, va, b, vb, dur
                    FROM seg0
                ),
                seg2 AS (
                    SELECT cell_start, is_gap, (e - s) AS overlap,
                        (va + (vb - va) * ((s - a)::DOUBLE / dur)) AS vs,
                        (va + (vb - va) * ((e - a)::DOUBLE / dur)) AS ve
                    FROM seg WHERE e > s
                ),
                integ AS (
                    SELECT cell_start,
                        SUM(CASE WHEN is_gap = 0 THEN (vs + ve) / 2.0 * overlap ELSE 0 END) AS integral_ms,
                        SUM(CASE WHEN is_gap = 0 THEN overlap ELSE 0 END) AS covered_ms,
                        SUM(CASE WHEN is_gap = 1 THEN overlap ELSE 0 END) AS missing_ms,
                        MAX(is_gap) AS has_gap
                    FROM seg2 GROUP BY cell_start
                ),
                base AS (
                    SELECT ${cellStartExpr} AS cell_start,
                        COUNT(*)::BIGINT AS n_scope,
                        COUNT(CASE WHEN v IS NOT NULL AND isfinite(v) THEN 1 END)::BIGINT AS n_finite
                    FROM src GROUP BY cell_start
                ),
                joined AS (
                    SELECT COALESCE(base.cell_start, integ.cell_start) AS cell_start,
                        COALESCE(base.n_scope, 0) AS n_scope,
                        COALESCE(base.n_finite, 0) AS n_finite,
                        integ.integral_ms, integ.covered_ms, integ.missing_ms,
                        COALESCE(integ.has_gap, 0) AS has_gap
                    FROM base FULL OUTER JOIN integ ON base.cell_start = integ.cell_start
                )
                SELECT ${colRowFromCellStart.col}::DOUBLE AS col_start,
                    ${colRowFromCellStart.row}::BIGINT AS row_idx,
                    cell_start::DOUBLE AS cell_start,
                    n_scope::BIGINT AS n_scope,
                    n_finite::BIGINT AS n_finite,
                    integral_ms::DOUBLE AS integral_ms,
                    covered_ms::DOUBLE AS covered_ms,
                    missing_ms::DOUBLE AS missing_ms,
                    has_gap::BIGINT AS has_gap,
                    ${cm}::BIGINT AS row_ms,
                    (SELECT coarse FROM heat_row) AS coarse,
                    (SELECT violations FROM mono)::BIGINT AS violations,
                    (SELECT m FROM med)::DOUBLE AS median_step
                FROM joined`;

            const rows = this._arrowRowsToObjects(await this._interactiveQuery(sql, { signal: opts?.signal || null }));
            const violations = rows.length ? Number(rows[0].violations) : 0;
            const medianStep = rows.length ? rows[0].median_step : null;
            if (rows.length && rows[0].row_ms != null) usedRowStepMs = Number(rows[0].row_ms);
            if (rows.length && rows[0].coarse === true) samplingIsCoarse = true;
            // Mirror the eager kernel: unsorted input or fewer than two finite
            // samples means no trustworthy integral.
            const integralAvailable = violations === 0 && medianStep != null;
            const cells = [];
            for (const row of rows) {
                const nScope = Number(row.n_scope) || 0;
                const nFinite = Number(row.n_finite) || 0;
                const hasGap = Number(row.has_gap) === 1;
                const coveredMs = row.covered_ms == null ? 0 : Number(row.covered_ms);
                const integralMs = row.integral_ms == null ? null : Number(row.integral_ms);
                cells.push({
                    columnStartMs: Number(row.col_start),
                    bucketStartMs: Number(row.col_start),
                    rowIndex: Number(row.row_idx),
                    nScope,
                    nFinite,
                    nInvalid: Math.max(0, nScope - nFinite),
                    integral: (integralAvailable && coveredMs > 0 && integralMs != null) ? integralMs / 3600000 : null,
                    coveredMs,
                    missingMs: row.missing_ms == null ? 0 : Number(row.missing_ms),
                    hasGap,
                });
            }
            traces.push({ varName, cells, integralAvailable, rowStepMs: usedRowStepMs });
        }

        return {
            ok: true,
            calendarMode,
            rowStepMs: usedRowStepMs,
            rowStepAuto: opts.rowStepMs == null && calendarMode === 'day-hour',
            samplingIsCoarse,
            blocked,
            traces,
        };
    }

    /**
     * Exact temporal-profile statistics for lazy files. Source rows are reduced
     * to calendar-period/bin aggregates in DuckDB; only O(periods × bins)
     * compact rows cross into JavaScript. Multiple variables share the scan.
     */
    async getTemporalProfileAggregates(legacyData, varNames, options = {}) {
        // Cancelled with the analysis that asked (analysis-busy-methods.js).
        const signal = options?.signal || null;
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getTemporalProfileAggregates: data is not DuckDB-backed (eager mode)');
        // The axis the panel shows, in epoch ms (`options.timeSql`, see
        // _calendarTimeSql); the file's datetime column without it.
        const timeSql = this._calendarTimeSql(legacyData, options);
        if (!timeSql) {
            return { ok: false, reason: 'notDatetime', blocked: [], traces: [] };
        }
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        const usable = [];
        const blocked = [];
        for (const item of requested) {
            if (this.hasSqlValue(item.variable)) usable.push(item);
            else blocked.push(item.varName);
        }
        if (!usable.length) return { ok: true, blocked, traces: [], medianStepMs: null };

        const period = ['day', 'week', 'month', 'year', 'multi-year'].includes(options.period) ? options.period : 'day';
        const resolutionUnit = period === 'multi-year'
            ? 'year'
            : (period === 'year' && options.resolutionUnit === 'month' ? 'month' : 'minute');
        const resolutionMinutes = resolutionUnit === 'minute' ? Number(options.resolutionMinutes) : null;
        const shiftMs = Math.trunc(Number(options.timeShiftMs) || 0);
        const rawCropRange = Array.isArray(options.cropRange) ? options.cropRange.map(Number) : null;
        let cropRange = rawCropRange?.length >= 2
            ? [Number.isFinite(rawCropRange[0]) ? rawCropRange[0] : null, Number.isFinite(rawCropRange[1]) ? rawCropRange[1] : null]
            : null;
        if (cropRange?.[0] != null && cropRange?.[1] != null && cropRange[0] > cropRange[1]) {
            cropRange = [cropRange[1], cropRange[0]];
        }
        const selectionRange = this._normalizeMsRange(options.selectionRange);
        const transforms = options.transforms || {};
        const baseMsExpr = `CAST((${timeSql.sql}) AS HUGEINT)`;
        const tExpr = shiftMs ? `(${baseMsExpr} + ${shiftMs})` : baseMsExpr;
        const where = [`(${timeSql.sql}) IS NOT NULL`];
        if (cropRange?.[0] != null) where.push(`${baseMsExpr} >= ${this._numericLiteral(cropRange[0])}`);
        if (cropRange?.[1] != null) where.push(`${baseMsExpr} <= ${this._numericLiteral(cropRange[1])}`);
        if (selectionRange) where.push(`${tExpr} BETWEEN ${this._numericLiteral(selectionRange[0])} AND ${this._numericLiteral(selectionRange[1])}`);
        const whereSql = where.join(' AND ');
        const valueExpressions = usable.map(({ variable, varName }) => {
            const transform = transforms[varName] || {};
            const gain = Number.isFinite(Number(transform.gain)) ? Number(transform.gain) : 1;
            const yOffset = Number.isFinite(Number(transform.yOffset)) ? Number(transform.yOffset) : 0;
            let expression = this._valueExpressionSql(variable, varName, { castDouble: true });
            if (gain !== 1) expression = `(${expression}) * ${this._numericLiteral(gain)}`;
            if (yOffset !== 0) expression = `(${expression}) + ${this._numericLiteral(yOffset)}`;
            return expression;
        });
        const cacheKey = this._temporalProfileCacheKey(meta, usable, {
            period, resolutionUnit, resolutionMinutes, shiftMs, cropRange, selectionRange,
            transforms, dayGrouping: options.dayGrouping, combineWeekends: options.combineWeekends === true,
            discardIncomplete: options.discardIncomplete, timeSql,
        });
        // Shared with any other caller asking the same (_sharedQuery): this
        // caller's signal lets go of it, and stops it if nobody else waits.
        return this._sharedQuery(this._temporalProfileCache, cacheKey, signal, async (signal) => {
            // The time axis alone, with the windows it may read (a row number).
            const statsArgs = { tableName: this._fromSql(legacyData, [{ _duckdbWindows: timeSql.windows }]), timeExpression: tExpr, whereSql };
            let statsRows = this._arrowRowsToObjects(await this._interactiveQuery(buildTemporalProfileTimeStatsSql(statsArgs), { signal }));
            let stats = statsRows[0] || {};
            let ordered = Number(stats.order_violations) > 0;
            if (ordered) {
                statsRows = this._arrowRowsToObjects(await this._interactiveQuery(buildTemporalProfileTimeStatsSql({ ...statsArgs, ordered: true }), { signal }));
                stats = statsRows[0] || {};
            }
            const medianStepMs = stats.median_step == null ? null : Number(stats.median_step);
            const scopeStart = selectionRange?.[0] ?? (stats.min_t == null ? null : Number(stats.min_t));
            const scopeEnd = selectionRange?.[1] ?? (stats.max_t == null ? null : Number(stats.max_t));
            const boundaryToleranceMs = Number.isFinite(medianStepMs) ? medianStepMs * 1.5 : 0;
            // Multi-year bins are the calendar years the DATA spans, not the
            // years the selection band covers: a band opened in 2017 over a
            // file that starts in 2019 must not grow two empty year bins. The
            // stats query already applies the selection, so its extent is the
            // same one the eager kernel reads off its cropped arrays.
            const spanStartMs = stats.min_t == null ? null : Number(stats.min_t);
            const spanEndMs = stats.max_t == null ? null : Number(stats.max_t);
            const aggregate = buildTemporalProfileFinalSql({
                spanStartMs,
                spanEndMs,
                tableName: this._fromSql(legacyData, [...usable.map(item => item.variable), { _duckdbWindows: timeSql.windows }]),
                timeExpression: tExpr,
                whereSql,
                valueExpressions,
                period,
                resolutionUnit,
                resolutionMinutes,
                gapThresholdMs: Number.isFinite(medianStepMs) ? medianStepMs * 1.5 : null,
                boundaryToleranceMs,
                scopeStart,
                scopeEnd,
                selectionActive: !!selectionRange,
                dayGrouping: options.dayGrouping,
                combineWeekends: options.combineWeekends === true,
                discardIncomplete: options.discardIncomplete,
                numericLiteral: value => this._numericLiteral(value),
                ordered,
            });
            if (!aggregate.ok) return { ...aggregate, blocked, traces: [] };
            const rows = this._arrowRowsToObjects(await this._interactiveQuery(aggregate.sql, { signal }));
            const reduced = temporalProfilesFromFinalRows(rows, {
                period,
                resolutionUnit,
                resolutionMinutes,
                spanStartMs,
                spanEndMs,
                dayGrouping: options.dayGrouping,
                combineWeekends: options.combineWeekends === true,
                discardIncomplete: options.discardIncomplete,
                valueCount: usable.length,
                medianStepMs,
                nScope: Number(stats.n_scope) || 0,
            });
            if (!reduced.ok) return { ...reduced, blocked, traces: [] };
            return {
                ok: true,
                blocked,
                medianStepMs,
                orderedInput: !ordered,
                traces: usable.map((item, index) => ({ varName: item.varName, result: reduced.results[index] })),
            };
        }, { limit: 12 });
    }

    _temporalProfileCacheKey(meta, usable, options) {
        if (!meta?.tableName) return null;
        const variables = usable.map(({ varName, variable }) => {
            const transform = options.transforms?.[varName] || {};
            return [varName, this._dataToolCacheToken(variable), Number(transform.gain ?? 1), Number(transform.yOffset ?? 0)].join('\u001d');
        }).join('\u001f');
        return [
            meta.tableName,
            'profile',
            Number(meta.appendRows) || 0,
            Number(meta.appendBytes) || 0,
            options.timeSql?.sql || '',
            options.period,
            options.resolutionUnit,
            options.resolutionMinutes ?? '',
            options.shiftMs,
            options.cropRange?.join('_') || '',
            options.selectionRange?.join('_') || '',
            options.dayGrouping || '',
            options.combineWeekends ? 1 : 0,
            options.discardIncomplete ? 1 : 0,
            variables,
        ].join('\u001e');
    }

    async getPhaseTrajectory(legacyData, varNames, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getPhaseTrajectory: data is not DuckDB-backed (eager mode)');
        const requested = [...new Set(varNames || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }))
            .filter(item => item.variable);
        if (!requested.length) {
            return {
                rowIndex: new Float64Array(0),
                time: new Float64Array(0),
                yByVar: new Map(),
                rowCount: 0,
                stride: 1,
                monotonic: true,
            };
        }

        const maxPoints = Math.max(2, Math.round(Number(options.maxPoints) || 10000));
        let sourceRange = Array.isArray(options.sourceTimeRange) ? options.sourceTimeRange : null;
        if (!sourceRange && Array.isArray(options.sourceRange)) {
            console.warn('[duckdb] getPhaseTrajectory option "sourceRange" is deprecated; use "sourceTimeRange".');
            sourceRange = options.sourceRange;
        }
        const cacheKey = this._phaseCacheKey(meta, requested, sourceRange, maxPoints);
        const cached = cacheKey ? this._phaseCache.get(cacheKey) : null;
        if (cached) {
            if (cached instanceof Promise) return cached;
            return { ...cached, _perf: { ...(cached._perf || {}), cacheHit: true } };
        }

        const promise = this._queryPhaseTrajectory(legacyData, meta, requested, sourceRange, maxPoints);
        if (cacheKey) this._rememberPhaseCache(cacheKey, promise);
        try {
            const result = await promise;
            if (cacheKey) this._phaseCache.set(cacheKey, result);
            return result;
        } catch (err) {
            if (cacheKey) this._phaseCache.delete(cacheKey);
            throw err;
        }
    }

    // ── Pearson correlation for variable pairs (lazy exact, TODO 9 phase 3) ──
    // One aggregate query per file computes corr/count/avg/stddev over the
    // source range for every pair, converting non-finite values to NULL and
    // applying pairwise deletion — exact parity with the eager kernel. Never
    // reads raw rows; returns O(pairs). All pairs are from `legacyData`.
    async getPairCorrelations(legacyData, pairs, options = {}) {
        // Cancelled with the analysis that asked (analysis-busy-methods.js).
        const signal = options?.signal || null;
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getPairCorrelations: data is not DuckDB-backed (eager mode)');
        const list = Array.isArray(pairs) ? pairs : [];
        const resolved = list.map(p => {
            const vx = legacyData.variables?.[p?.x];
            const vy = legacyData.variables?.[p?.y];
            return { pair: p, vx, vy, ok: !!(vx && vy) };
        });
        const active = resolved.filter(r => r.ok);
        if (!active.length) return resolved.map(() => ({ status: 'noSql' }));

        if (!(await this._supportsCorr())) {
            return resolved.map(r => ({ status: r.ok ? 'noCorr' : 'noSql' }));
        }

        const gain = Number.isFinite(Number(options.gain)) ? Number(options.gain) : 1;
        const yOffset = Number.isFinite(Number(options.yOffset)) ? Number(options.yOffset) : 0;
        const sourceRange = Array.isArray(options.sourceTimeRange) ? options.sourceTimeRange : null;

        const cacheKey = this._pairCorrelationCacheKey(meta, active, sourceRange, gain, yOffset);
        const cached = cacheKey ? this._correlationCache.get(cacheKey) : undefined;
        if (cached !== undefined && !(cached instanceof Promise)) return this._reindexPairResults(resolved, cached);

        const timeCol = meta.timeColumn;
        const escTime = String(timeCol).replace(/"/g, '""');
        const timeKind = legacyData?.metadata?.timeKind;
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);
        const where = this._phaseWhereSql(tExpr, sourceRange);
        const gLit = this._numericLiteral(gain);
        const oLit = this._numericLiteral(yOffset);
        // gain/yOffset go into SQL so a negative gain flips r's sign exactly as
        // it does on screen; positive gain/offset leave r unchanged.
        const valueExpr = (variable, name) => `(${this._valueExpressionSql(variable, name, { castDouble: true })} * ${gLit} + ${oLit})`;
        const pairExprs = active.map((r, i) => ({ i, vx: valueExpr(r.vx, r.pair.x), vy: valueExpr(r.vy, r.pair.y) }));
        const tableName = this._fromSql(legacyData, active.flatMap(r => [r.vx, r.vy]));
        const sql = buildPairCorrelationSql(tExpr, tableName, where, pairExprs);
        // The moments about an origin of each pair, read into the eager
        // kernel's own correlationFromPairMoments: the same r, and the same
        // refusal out of the double's range (Codex re-audit A2, M3). corr()
        // remains for an engine without the regr_* aggregates.
        const viaMoments = await this._supportsRegr();

        // Shared with any other caller asking the same (_sharedQuery): this
        // caller's signal lets go of it, and stops it if nobody else waits.
        const activeResults = await this._sharedQuery(this._correlationCache, cacheKey, signal, async (querySignal) => {
            if (viaMoments) {
                const pass1 = await this._pairMomentsPass1(tableName, where, pairExprs, querySignal);
                return pass1.map(({ nScope, moments }) => {
                    const r = correlationFromPairMoments(moments);
                    const nPair = moments.n || 0;
                    return {
                        nScope, nPair, nExcluded: Math.max(0, nScope - nPair),
                        r: r.r, r2: r.r2, meanX: r.status === 'ok' ? r.meanX : NaN, stdX: r.status === 'ok' ? r.stdX : NaN,
                        meanY: r.status === 'ok' ? r.meanY : NaN, stdY: r.status === 'ok' ? r.stdY : NaN,
                        status: r.status, ...(r.reason ? { reason: r.reason } : {}),
                    };
                });
            }
            const result = await this._interactiveQuery(sql, { signal: querySignal });
            return parsePairCorrelations(
                (name) => { const v = result?.getChild?.(name)?.get(0); return v == null ? NaN : Number(v); },
                active.length,
            );
        }, { limit: 12 });
        return this._reindexPairResults(resolved, activeResults);
    }


    // ── The derivative of a state variable (state animation) ──────────────
    // The Data tools' centered derivative (lazy-tool-sql.js, derivativeWindows)
    // of `varName` over every row of the file, as window columns: `d` its
    // column, `t` the time of each row as the app shows it (the row's number
    // on a file without a time column), `from` what carries both.
    _stateDerivativeSql(legacyData, varName, kind = 'numeric') {
        const variable = legacyData?.variables?.[varName];
        if (!legacyData?._duckdb || !variable || !this.hasSqlValue(variable)) return null;
        const valueSql = this._valueExpressionSql(variable, varName, { castDouble: true });
        const timeSql = this.timeValueSql(legacyData);
        const built = derivativeWindows(valueSql, timeSql, {
            kind: timeSql ? kind : 'index',
            method: 'centered',
            deps: variable._duckdbWindows || [],
        });
        let windows = built.windows;
        let t = timeSql;
        if (!t) {
            const row = rowIndexWindow();
            windows = mergeWindows(windows, [row]);
            t = quoteIdent(row.column);
        }
        return { d: quoteIdent(built.column.column), t, windows };
    }

    /**
     * The derivative of `varName` at the rows whose time is in `times` (the
     * overview's instants, which are rows of the file): one value per entry of
     * `times`, NaN where the derivative has none. Computed from the rows of
     * the file next to each of them, never from the overview's own samples.
     * `kind`: the time axis ('numeric', 'datetime' or 'index'), as
     * utils/state-derivative.js derivativeTimeContext says it.
     */
    async getDerivativeAtTimes(legacyData, varName, times, { kind = 'numeric', signal = null } = {}) {
        const built = this._stateDerivativeSql(legacyData, varName, kind);
        if (!built) return null;
        const n = times?.length || 0;
        const out = new Float64Array(n).fill(NaN);
        const wanted = new Map();
        for (let i = 0; i < n; i++) {
            const t = Number(times[i]);
            if (!Number.isFinite(t)) continue;
            const at = wanted.get(t);
            if (at) at.push(i); else wanted.set(t, [i]);
        }
        if (!wanted.size) return out;
        const from = this._fromSql(legacyData, [{ _duckdbWindows: built.windows }]);
        const instants = [...wanted.keys()];
        // In batches: a list of every instant of a wide overview is a long
        // statement, and each batch is one scan that stops with `signal`.
        const BATCH = 20000;
        const seen = new Set();
        for (let start = 0; start < instants.length; start += BATCH) {
            const list = instants.slice(start, start + BATCH).map(t => doubleLiteral(t)).join(', ');
            const result = await this._interactiveQuery(`
                SELECT ${built.t} AS t, ${built.d} AS d
                FROM ${from}
                WHERE ${built.t} IN (SELECT unnest([${list}]::DOUBLE[]));
            `, { signal });
            const t = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
            const d = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
            for (let row = 0; row < t.length; row++) {
                // Rows at the same instant: the first of them, as the overview
                // shows one sample for it.
                if (seen.has(t[row])) continue;
                seen.add(t[row]);
                const value = Number.isFinite(d[row]) ? d[row] : NaN;
                for (const index of wanted.get(t[row]) || []) out[index] = value;
            }
        }
        return out;
    }

    /**
     * Which signal of the file is the derivative of `varName`: for each of
     * `candidates`, over every row where the derivative and the candidate are
     * finite, the number of rows and the sums of d² and (c − d)² — what
     * utils/state-derivative.js derivativeMatchSums returns for a file in
     * memory, here as SQL aggregates (the same sums, in another order: equal
     * within rounding). `{ rows, sums }`, or null when `varName` has no SQL.
     */
    async getDerivativeMatchSums(legacyData, varName, candidates, { kind = 'numeric', signal = null } = {}) {
        const built = this._stateDerivativeSql(legacyData, varName, kind);
        if (!built) return null;
        const list = (candidates || []).map(name => ({ name, variable: legacyData.variables?.[name] }));
        const sums = list.map(() => ({ n: 0, sumD2: 0, sumE2: 0 }));
        let rows = 0;
        const usable = list
            .map((item, index) => ({ ...item, index }))
            .filter(item => item.variable && this.hasSqlValue(item.variable));
        const finite = sql => `(${sql} IS NOT NULL AND isfinite(${sql}))`;
        const number = value => (value == null ? 0 : Number(value));
        // A hundred candidates a scan: three aggregates each.
        const BATCH = 100;
        for (let start = 0; start < Math.max(1, usable.length); start += BATCH) {
            const batch = usable.slice(start, start + BATCH);
            const from = this._fromSql(legacyData, [{ _duckdbWindows: built.windows }, ...batch.map(item => item.variable)]);
            const inner = batch
                .map((item, i) => `${this._valueExpressionSql(item.variable, item.name, { castDouble: true })} AS c${i}`);
            const outer = batch.flatMap((_, i) => {
                const both = `${finite('d')} AND ${finite(`c${i}`)}`;
                return [
                    `COUNT(*) FILTER (WHERE ${both})::DOUBLE AS n${i}`,
                    `SUM(d * d) FILTER (WHERE ${both}) AS s${i}`,
                    `SUM((c${i} - d) * (c${i} - d)) FILTER (WHERE ${both}) AS e${i}`,
                ];
            });
            const result = await this._interactiveQuery(`
                SELECT ${[`COUNT(*) FILTER (WHERE ${finite('d')})::DOUBLE AS rows_d`, ...outer].join(',\n                       ')}
                FROM (SELECT ${[`${built.d} AS d`, ...inner].join(', ')} FROM ${from});
            `, { signal });
            const read = name => number(result?.getChild?.(name)?.get(0));
            rows = read('rows_d');
            batch.forEach((item, i) => {
                sums[item.index] = { n: read(`n${i}`), sumD2: read(`s${i}`), sumE2: read(`e${i}`) };
            });
        }
        return { rows, sums };
    }

    /**
     * The trajectory a state animation plays on a file in memory-saving mode:
     * the rows of the file, in its order, each with the values of `names` and
     * the derivative of each of `computed` there — every row when they are at
     * most `maxPoints`, else the first, the last and one of every `stride`
     * (the result says which: `rowCount`, `stride`). The derivative of a row
     * is the Data tools' centered derivative over the rows of the FILE next to
     * it, not over the rows kept.
     *
     * Null when a signal has no SQL form. Throws, as getPhaseTrajectory does,
     * for a file whose rows are not in time order.
     */
    async getStateTrajectory(legacyData, names, options = {}) {
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getStateTrajectory: data is not DuckDB-backed (eager mode)');
        const signal = options.signal || null;
        const requested = [...new Set(names || [])]
            .map(varName => ({ varName, variable: legacyData.variables?.[varName] }));
        if (!requested.length || requested.some(item => !item.variable || !this.hasSqlValue(item.variable))) return null;
        const computed = [...new Set(options.computed || [])];
        const derivativeColumn = name => `\u0000d/dt\u0000${name}`;
        for (const name of computed) {
            const built = this._stateDerivativeSql(legacyData, name, options.kind || 'numeric');
            if (!built) return null;
            // A column of the windowed relation, read as a signal is.
            requested.push({ varName: derivativeColumn(name), variable: { _duckdbExpr: built.d, _duckdbWindows: built.windows } });
        }
        const maxPoints = Math.max(2, Math.round(Number(options.maxPoints) || 10000));
        const sourceRange = Array.isArray(options.sourceTimeRange) ? options.sourceTimeRange : null;
        // Only a finished read is shared: one that is cancelled is its asker's.
        const cacheKey = this._phaseCacheKey(meta, requested, sourceRange, maxPoints);
        const cached = cacheKey ? this._phaseCache.get(cacheKey) : null;
        const result = cached && !(cached instanceof Promise)
            ? cached
            : await this._queryPhaseTrajectory(legacyData, meta, requested, sourceRange, maxPoints, { signal });
        if (cacheKey && result !== cached) this._rememberPhaseCache(cacheKey, result);
        const nameSet = new Set(names || []);
        return {
            rowIndex: result.rowIndex,
            time: result.time,
            yByVar: new Map([...result.yByVar].filter(([name]) => nameSet.has(name))),
            derivativeByVar: new Map(computed.map(name => [name, result.yByVar.get(derivativeColumn(name))])),
            rowCount: result.rowCount,
            stride: result.stride,
        };
    }

    // Exact per-pair OLS fitting over the source rows (never overview/stride) —
    // the analogue of getPhaseTrajectory but for statistics. `pairs` is
    // [{ x, y, model, signX, signY }]; returns one result per pair aligned to the
    // input: { status, model, nScope, fit } where fit is the same shape the eager
    // kernel produces (linearFromMoments / quadraticFromMoments), or a status of
    // 'noSql' / 'noRegr' when unavailable.
    async getPhaseRegressionStats(legacyData, pairs, options = {}) {
        // Cancelled with the analysis that asked (analysis-busy-methods.js).
        const signal = options?.signal || null;
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getPhaseRegressionStats: data is not DuckDB-backed (eager mode)');
        const list = Array.isArray(pairs) ? pairs : [];
        const resolved = list.map(p => {
            const vx = legacyData.variables?.[p?.x];
            const vy = legacyData.variables?.[p?.y];
            const model = (p?.model === 'linear' || p?.model === 'quadratic' || p?.model === 'power') ? p.model : 'none';
            return { pair: p, vx, vy, model, ok: !!(vx && vy) && model !== 'none' };
        });
        const active = resolved.filter(r => r.ok);
        if (!active.length) return resolved.map(r => ({ status: r.model === 'none' ? 'none' : 'noSql', model: r.model }));

        if (!(await this._supportsRegr())) {
            return resolved.map(r => ({ status: r.ok ? 'noRegr' : (r.model === 'none' ? 'none' : 'noSql'), model: r.model }));
        }

        const gain = Number.isFinite(Number(options.gain)) ? Number(options.gain) : 1;
        const yOffset = Number.isFinite(Number(options.yOffset)) ? Number(options.yOffset) : 0;
        const sourceRange = Array.isArray(options.sourceTimeRange) ? options.sourceTimeRange : null;

        const cacheKey = this._regressionCacheKey(meta, active, sourceRange, gain, yOffset);
        const cached = cacheKey ? this._regressionCache.get(cacheKey) : null;
        if (cached) {
            const activeResults = cached instanceof Promise ? await cached : cached;
            return this._reindexRegressionResults(resolved, activeResults);
        }

        const timeCol = meta.timeColumn;
        const escTime = String(timeCol).replace(/"/g, '""');
        const timeKind = legacyData?.metadata?.timeKind;
        const tExpr = meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);
        const where = this._phaseWhereSql(tExpr, sourceRange);
        const oLit = this._numericLiteral(yOffset);
        // Bake gain, per-variable sign and offset into the value expression so the
        // coefficients match the eager transformed data exactly (transformed =
        // raw * gain * sign + yOffset).
        const valueExpr = (variable, name, sign) => {
            const gLit = this._numericLiteral(gain * (sign < 0 ? -1 : 1));
            return `(${this._valueExpressionSql(variable, name, { castDouble: true })} * ${gLit} + ${oLit})`;
        };
        // A power fit is a straight line through (log10 x, log10 y). Rows
        // without a logarithm (≤ 0) become NULL, which the paired CTE drops
        // and counts as excluded, exactly as the eager kernel does.
        const logOf = (expr) => `(CASE WHEN ${expr} > 0 THEN log10(${expr}) END)`;
        const pairExprs = active.map((r, i) => {
            const vx = valueExpr(r.vx, r.pair.x, r.pair.signX);
            const vy = valueExpr(r.vy, r.pair.y, r.pair.signY);
            return r.model === 'power' ? { i, vx: logOf(vx), vy: logOf(vy) } : { i, vx, vy };
        });

        const promise = this._runRegressionQueries(
            this._fromSql(legacyData, active.flatMap(r => [r.vx, r.vy])), where, pairExprs, active, signal);
        if (cacheKey) this._rememberRegressionCache(cacheKey, promise);
        try {
            const activeResults = await promise;
            if (cacheKey) this._regressionCache.set(cacheKey, activeResults);
            return this._reindexRegressionResults(resolved, activeResults);
        } catch (err) {
            if (cacheKey) this._regressionCache.delete(cacheKey);
            throw err;
        }
    }

    // Passes 0 and 1 of pair-regression-sql.js: an origin per pair, then the
    // moments about it (means with the origin added back).
    async _pairMomentsPass1(tableName, where, pairExprs, signal = null) {
        const scalar = (result) => (name) => { const v = result?.getChild?.(name)?.get(0); return v == null ? NaN : Number(v); };
        const res0 = await this._interactiveQuery(buildPairOriginSql(tableName, where, pairExprs), { signal });
        const origins = parsePairOrigins(scalar(res0), pairExprs.length);
        const sql1 = buildRegressionPass1Sql(tableName, where, pairExprs, origins, doubleLiteral);
        const res1 = await this._interactiveQuery(sql1, { signal });
        return parseRegressionPass1(scalar(res1), pairExprs.length, origins);
    }

    async _runRegressionQueries(tableName, where, pairExprs, active, signal = null) {
        // Pass 1: moments + centre/scale for every pair.
        const pass1 = await this._pairMomentsPass1(tableName, where, pairExprs, signal);

        // Pass 2: quadratic sufficient statistics (centred), only where needed.
        const quadExprs = [];
        active.forEach((r, i) => {
            if (r.model !== 'quadratic') return;
            const { centerX, scaleX } = pass1[i];
            if (!Number.isFinite(centerX) || !(scaleX > 0)) return; // will be flagged below
            quadExprs.push({ i, vx: pairExprs[i].vx, vy: pairExprs[i].vy, centerX, scaleX });
        });
        let pass2 = new Map();
        if (quadExprs.length) {
            const sql2 = buildRegressionPass2Sql(tableName, where, quadExprs, doubleLiteral);
            const res2 = await this._interactiveQuery(sql2, { signal });
            pass2 = parseRegressionPass2(
                (name) => { const v = res2?.getChild?.(name)?.get(0); return v == null ? NaN : Number(v); },
                quadExprs,
            );
        }

        return active.map((r, i) => {
            const { nScope, moments, centerX, scaleX } = pass1[i];
            if (r.model === 'linear') {
                return { status: 'ok', model: 'linear', nScope, fit: linearFromMoments(moments) };
            }
            if (r.model === 'power') {
                return { status: 'ok', model: 'power', nScope, fit: powerFromMoments(moments) };
            }
            // quadratic
            const stats = pass2.get(i);
            if (!stats) {
                // centre/scale undefined (constant/insufficient X) → degenerate fit.
                const degenerate = quadraticFromMoments({
                    n: moments.n, nExcluded: moments.nExcluded, centerX, scaleX,
                    S0: NaN, S1: NaN, S2: NaN, S3: NaN, S4: NaN, T0: NaN, T1: NaN, T2: NaN, YY: NaN,
                    minX: moments.minX, maxX: moments.maxX,
                });
                return { status: 'ok', model: 'quadratic', nScope, fit: degenerate };
            }
            const fit = quadraticFromMoments({
                n: moments.n, nExcluded: moments.nExcluded, centerX, scaleX,
                ...stats, minX: moments.minX, maxX: moments.maxX,
            });
            return { status: 'ok', model: 'quadratic', nScope, fit };
        });
    }

    _reindexRegressionResults(resolved, activeResults) {
        let k = 0;
        return resolved.map(r => (r.ok
            ? (activeResults[k++] ?? { status: 'undefined', model: r.model })
            : { status: r.model === 'none' ? 'none' : 'noSql', model: r.model }));
    }

    _regressionCacheKey(meta, active, sourceRange, gain, yOffset) {
        const tableName = meta?.tableName;
        if (!tableName) return null;
        const pairsKey = active.map(r => (
            `${r.pair.x}${this._dataToolCacheToken(r.vx)}${r.pair.y}${this._dataToolCacheToken(r.vy)}`
            + `${r.model}${r.pair.signX < 0 ? '-' : '+'}${r.pair.signY < 0 ? '-' : '+'}`
        )).join('');
        const rangeKey = Array.isArray(sourceRange) && sourceRange.length >= 2
            ? `${this._roundedRangeKey(Number(sourceRange[0]))}${this._roundedRangeKey(Number(sourceRange[1]))}`
            : 'full';
        const version = [Number(meta.appendRows) || 0, Number(meta.appendBytes) || 0, Number(meta.totalRows) || ''].join('');
        return [tableName, 'regr', pairsKey, rangeKey, gain, yOffset, version].join('');
    }

    _rememberRegressionCache(key, value) {
        this._regressionCache.set(key, value);
        while (this._regressionCache.size > 12) {
            const first = this._regressionCache.keys().next().value;
            this._regressionCache.delete(first);
        }
    }

    /**
     * Exact per-segment trend statistics over the source rows (never the
     * overview): what the Trend analysis puts in its table. One scan per pass
     * for ALL the segments given, whatever their ranges (src/data/trend-sql.js).
     *
     * `segments` is [{ varName, sign, sourceRange: [lo, hi], origin, divisor,
     * band, quadratic }] where t′ = (t − origin) / divisor over the file's own
     * time column and `band` is { lower, upper } or null. Returns one result per
     * segment, aligned to the input: `{ status: 'ok', trend }` with `trend` in
     * the shape the kernel gives (src/utils/trend-fit.js, assembleTrend), or
     * `{ status: 'noSql' | 'noRegr' }`.
     *
     * A file whose time axis is generated from the row number has no time
     * column to filter or shift, so it is not served here: the panel streams
     * the kernel over its rows instead, which is exact as well.
     */
    async getTrendStats(legacyData, segments, options = {}) {
        // Cancelled with the analysis that asked (analysis-busy-methods.js).
        const signal = options?.signal || null;
        const meta = legacyData?._duckdb;
        if (!meta) throw new Error('getTrendStats: data is not DuckDB-backed (eager mode)');
        const list = Array.isArray(segments) ? segments : [];
        const tExpr = this.timeValueSql(legacyData);
        const resolved = list.map((input) => {
            const variable = legacyData.variables?.[input?.varName];
            const range = Array.isArray(input?.sourceRange) ? input.sourceRange.map(Number) : null;
            const ok = !!tExpr
                && !!variable
                && this.hasSqlValue(variable)
                && !!range && range.length >= 2 && range.every(Number.isFinite)
                && Number.isFinite(Number(input?.origin))
                && Number.isFinite(Number(input?.divisor)) && Number(input.divisor) !== 0;
            return { input, variable, range, ok };
        });
        const active = resolved.filter(r => r.ok);
        if (!active.length) return resolved.map(() => ({ status: 'noSql' }));
        if (!(await this._supportsRegr())) {
            return resolved.map(r => ({ status: r.ok ? 'noRegr' : 'noSql' }));
        }

        const gain = Number.isFinite(Number(options.gain)) ? Number(options.gain) : 1;
        const yOffset = Number.isFinite(Number(options.yOffset)) ? Number(options.yOffset) : 0;
        const oLit = this._numericLiteral(yOffset);
        const lit = (value) => this._numericLiteral(value);
        // Gain, per-variable sign and offset baked in, so the numbers match the
        // eager transformed data: transformed = raw * gain * sign + yOffset.
        const segExprs = active.map((r, i) => {
            const gLit = this._numericLiteral(gain * (Number(r.input.sign) < 0 ? -1 : 1));
            const value = this._valueExpressionSql(r.variable, r.input.varName, { castDouble: true });
            // What an open bound is, decided by the kernel's own reader: an
            // empty, absent or non-finite bound is ±∞ (and Number(null) is 0,
            // which must never pass as a bound of zero).
            const band = trendBand(r.input.band);
            return {
                i,
                y: `(${value} * ${gLit} + ${oLit})`,
                lo: Math.min(r.range[0], r.range[1]),
                hi: Math.max(r.range[0], r.range[1]),
                origin: Number(r.input.origin),
                divisor: Number(r.input.divisor),
                lower: Number.isFinite(band.lower) ? band.lower : NaN,
                upper: Number.isFinite(band.upper) ? band.upper : NaN,
            };
        });
        // The union of the segments' ranges: the rows any of them can use.
        const union = [
            Math.min(...segExprs.map(s => s.lo)),
            Math.max(...segExprs.map(s => s.hi)),
        ];
        const where = this._phaseWhereSql(tExpr, union);
        const from = this._fromSql(legacyData, active.map(r => r.variable));

        const sql1 = buildTrendPass1Sql(from, where, tExpr, segExprs, lit);
        const res1 = await this._interactiveQuery(sql1, { signal });
        const pass1 = parseTrendPass1(
            (name) => { const v = res1?.getChild?.(name)?.get(0); return v == null ? NaN : Number(v); },
            segExprs,
        );

        // Pass 2 only for the segments that want a parabola and whose centre
        // and scale pass 1 could define (three rows and some spread in t′).
        const quadExprs = pass1.filter((p, i) => (
            active[i].input.quadratic !== false && Number.isFinite(p.centerX) && p.scaleX > 0
        ));
        let pass2 = new Map();
        if (quadExprs.length) {
            const sql2 = buildTrendPass2Sql(from, where, tExpr, segExprs, quadExprs, lit);
            const res2 = await this._interactiveQuery(sql2, { signal });
            pass2 = parseTrendPass2(
                (name) => { const v = res2?.getChild?.(name)?.get(0); return v == null ? NaN : Number(v); },
                quadExprs,
            );
        }

        const activeResults = active.map((r, i) => {
            const { nScope, nOutliers, moments, minY, maxY, centerX, scaleX } = pass1[i];
            let quadratic = null;
            if (r.input.quadratic !== false) {
                const stats = pass2.get(i);
                quadratic = quadraticFromMoments({
                    n: moments.n, nExcluded: moments.nExcluded, centerX, scaleX,
                    ...(stats || { S0: NaN, S1: NaN, S2: NaN, S3: NaN, S4: NaN, T0: NaN, T1: NaN, T2: NaN, YY: NaN }),
                    minX: moments.minX, maxX: moments.maxX,
                });
            }
            return {
                status: 'ok',
                trend: assembleTrend({
                    nScope,
                    nOutliers,
                    moments,
                    minY: moments.n ? minY : NaN,
                    maxY: moments.n ? maxY : NaN,
                    quadratic,
                }),
            };
        });
        let k = 0;
        return resolved.map(r => (r.ok ? (activeResults[k++] ?? { status: 'noSql' }) : { status: 'noSql' }));
    }

    async _supportsRegr() {
        if (this._regrCapable !== null) return this._regrCapable;
        try {
            await this._interactiveQuery('SELECT regr_slope(2.0, 1.0), regr_sxx(2.0, 1.0);');
            this._regrCapable = true;
        } catch (_) {
            this._regrCapable = false;
        }
        return this._regrCapable;
    }

    _reindexPairResults(resolved, activeResults) {
        let k = 0;
        return resolved.map(r => (r.ok ? (activeResults[k++] ?? { status: 'undefined' }) : { status: 'noSql' }));
    }

    _pairCorrelationCacheKey(meta, active, sourceRange, gain, yOffset) {
        const tableName = meta?.tableName;
        if (!tableName) return null;
        const pairsKey = active.map(r => (
            `${r.pair.x}${this._dataToolCacheToken(r.vx)}${r.pair.y}${this._dataToolCacheToken(r.vy)}`
        )).join('');
        const rangeKey = Array.isArray(sourceRange) && sourceRange.length >= 2
            ? `${this._roundedRangeKey(Number(sourceRange[0]))}${this._roundedRangeKey(Number(sourceRange[1]))}`
            : 'full';
        const version = [Number(meta.appendRows) || 0, Number(meta.appendBytes) || 0, Number(meta.totalRows) || ''].join('');
        return [tableName, 'corr', pairsKey, rangeKey, gain, yOffset, version].join('');
    }

    async _supportsCorr() {
        if (this._corrCapable !== null) return this._corrCapable;
        try {
            await this._interactiveQuery('SELECT corr(1.0, 2.0) AS c;');
            this._corrCapable = true;
        } catch (_) {
            this._corrCapable = false;
        }
        return this._corrCapable;
    }

    async _queryPhaseTrajectory(legacyData, meta, requested, sourceRange, maxPoints, { signal = null } = {}) {
        if (signal?.aborted) throw this._queryAbortError();
        const queryStartedAt = this._now();
        const timeCol = meta.timeColumn;
        const escTime = timeCol.replace(/"/g, '""');
        const timeKind = legacyData?.metadata?.timeKind;
        // A file with no time column: its axis is the row's number, which is
        // what the rows are numbered by below (a window function cannot stand
        // in a WHERE, and the rows are in order by construction).
        const generated = !!meta.generatedTime;
        const tExpr = generated ? null : (meta.timeExprSql || (timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`));
        const tableName = this._fromSql(legacyData, requested.map(item => item.variable));
        const where = generated ? 'TRUE' : this._phaseWhereSql(tExpr, sourceRange);

        return this._withConnectionLock(async () => {
            // A request that waited its turn behind another query and was
            // cancelled meanwhile never starts its scan.
            if (signal?.aborted) throw this._queryAbortError();
            await this._enterPhasePhysicalOrderMode();
            try {
            const statsSql = generated ? `
                SELECT COUNT(*)::BIGINT AS n, 0::BIGINT AS violations FROM ${tableName};
            ` : `
                WITH sequenced AS (
                    SELECT ${tExpr} AS t,
                           LAG(${tExpr}) OVER () AS previous_t
                    FROM ${tableName}
                    WHERE ${where}
                )
                SELECT COUNT(*)::BIGINT AS n,
                       SUM(CASE WHEN previous_t IS NOT NULL AND t < previous_t THEN 1 ELSE 0 END)::BIGINT AS violations
                FROM sequenced;
            `;
            const statsResult = await this._interactiveQueryUnlocked(statsSql, { signal });
            const rowCount = Number(statsResult.getChild('n')?.get(0) ?? 0);
            const violations = Number(statsResult.getChild('violations')?.get(0) ?? 0);
            if (!Number.isFinite(rowCount) || rowCount <= 0) {
                return {
                    rowIndex: new Float64Array(0),
                    time: new Float64Array(0),
                    yByVar: new Map(requested.map(({ varName }) => [varName, new Float64Array(0)])),
                    rowCount: 0,
                    stride: 1,
                    monotonic: true,
                    _perf: this._phasePerf({
                        mode: 'empty',
                        startedAt: queryStartedAt,
                        extractStartedAt: this._now(),
                        result: statsResult,
                        rows: 0,
                        requested,
                        maxPoints,
                        rowCount: 0,
                        stride: 1,
                        violations: 0,
                    }),
                };
            }
            if (violations > 0) {
                throw new Error('Phase trajectory requires the file to be sorted by time. This lazy CSV/Parquet is not monotonic in physical row order; convert/sort to Parquet before opening a phase plot.');
            }

            const last = rowCount - 1;
            const stride = rowCount <= maxPoints
                ? 1
                : Math.max(1, Math.ceil(last / Math.max(1, maxPoints - 1)));
            const valueSelect = requested
                .map(({ variable, varName }, index) => `${this._valueExpressionSql(variable, varName, { castDouble: true })} AS v${index}`)
                .join(',\n                       ');
            const valueNames = requested.map((_, index) => `v${index}`).join(', ');
            const sql = `
                WITH numbered AS (
                    SELECT (ROW_NUMBER() OVER () - 1)::BIGINT AS rn,
                           ${generated ? '(ROW_NUMBER() OVER () - 1)' : tExpr}::DOUBLE AS t,
                           ${valueSelect}
                    FROM ${tableName}
                    WHERE ${where}
                )
                SELECT rn::DOUBLE AS __rn,
                       t,
                       ${valueNames}
                FROM numbered
                WHERE rn = 0
                   OR rn = ${Math.round(last)}
                   OR rn % ${Math.round(stride)} = 0
                ORDER BY rn;
            `;
            const result = await this._interactiveQueryUnlocked(sql, { signal });
            const extractStartedAt = this._now();
            const yByVar = new Map();
            requested.forEach(({ varName }, index) => {
                yByVar.set(varName, this._extractColumnAsFloat64(result, index + 2, 'DOUBLE'));
            });
            const rowIndex = this._extractColumnAsFloat64(result, 0, 'DOUBLE');
            const time = this._extractColumnAsFloat64(result, 1, 'DOUBLE');
            return {
                rowIndex,
                time,
                yByVar,
                rowCount,
                stride,
                monotonic: true,
                _perf: this._phasePerf({
                    mode: 'physical-stride',
                    startedAt: queryStartedAt,
                    extractStartedAt,
                    result,
                    rows: time.length,
                    requested,
                    maxPoints,
                    rowCount,
                    stride,
                    violations,
                }),
            };
            } finally {
                await this._leavePhasePhysicalOrderMode();
            }
        });
    }

    async _enterPhasePhysicalOrderMode() {
        try {
            // Single-threaded physical-order mode is slower, but it keeps
            // ROW_NUMBER() OVER () tied to scan order for phase trajectories.
            await this._conn.query(`PRAGMA threads=${DUCKDB_PHASE_THREADS}`);
            await this._conn.query(`PRAGMA preserve_insertion_order=${DUCKDB_PHASE_PRESERVE_INSERTION_ORDER}`);
        } catch (_) { /* best-effort: phase still has the monotonicity guard */ }
    }

    async _leavePhasePhysicalOrderMode() {
        try {
            await this._conn.query(`PRAGMA preserve_insertion_order=${DUCKDB_DEFAULT_PRESERVE_INSERTION_ORDER}`);
            await this._conn.query(`PRAGMA threads=${DUCKDB_DEFAULT_THREADS}`);
        } catch (_) { /* restore is best-effort */ }
    }

    _phaseWhereSql(tExpr, sourceRange) {
        const clauses = [`${tExpr} IS NOT NULL`];
        if (Array.isArray(sourceRange) && sourceRange.length >= 2) {
            let [lo, hi] = sourceRange.map(Number);
            if (Number.isFinite(lo) && Number.isFinite(hi)) {
                if (lo > hi) [lo, hi] = [hi, lo];
                clauses.push(`${tExpr} BETWEEN ${this._numericLiteral(lo)} AND ${this._numericLiteral(hi)}`);
            }
        }
        return clauses.join(' AND ');
    }

    _phasePerf({ mode, startedAt, extractStartedAt, result, rows, requested, maxPoints, rowCount, stride, violations }) {
        const finishedAt = this._now();
        const queryPerf = result?._omvPerf || {};
        return {
            mode,
            vars: requested.length,
            rows,
            target: maxPoints,
            rowCount,
            stride,
            monotonicViolations: violations,
            queryMs: this._roundMs(queryPerf.totalMs ?? (extractStartedAt - startedAt)),
            sendMs: this._roundMs(queryPerf.sendMs),
            readMs: this._roundMs(queryPerf.readMs),
            extractMs: this._roundMs(finishedAt - extractStartedAt),
            totalMs: this._roundMs(finishedAt - startedAt),
            cacheHit: false,
        };
    }

    async _ensureAppendTable(meta, csvProfile) {
        if (meta.appendTableName && meta.combinedViewName) return;
        const base = meta.baseTableName || meta.tableName;
        const append = `${base}_append`;
        const combined = `${base}_live`;
        const specs = this._csvColumnSpecs(csvProfile);
        const columns = specs
            .map(({ name, type, readType }) => `${this._quoteIdent(name)} ${readType || type || 'VARCHAR'}`)
            .join(', ');
        await this._conn.query(`CREATE TABLE IF NOT EXISTS ${append} (${columns})`);
        await this._conn.query(`
            CREATE OR REPLACE VIEW ${combined} AS
            SELECT * FROM ${base}
            UNION ALL
            SELECT * FROM ${append}
        `);
        meta.baseTableName = base;
        meta.appendTableName = append;
        meta.combinedViewName = combined;
        meta.tableName = combined;
        meta.csvProfile = meta.csvProfile || this._cloneCsvProfile(csvProfile);
    }

    async _currentDuckDbRowCount(meta) {
        const cached = Number(meta?.totalRows);
        if (Number.isFinite(cached) && cached >= 0) return Math.floor(cached);
        const tableName = meta?.tableName;
        if (!tableName) return 0;
        const result = await this._conn.query(`SELECT COUNT(*)::BIGINT AS n FROM ${tableName}`);
        const count = Number(result.getChild('n')?.get(0) ?? 0);
        return Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0;
    }

    _generatedIndexProjectionSql(columnNames, offset = 0, csvProfile = null) {
        const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
        return this._projectionSql(columnNames, {
            sourceNames: [],
            sql: `(${safeOffset} + ROW_NUMBER() OVER () - 1)::DOUBLE`,
        }, csvProfile);
    }

    _cloneCsvProfile(csvProfile) {
        if (!csvProfile) return null;
        if (typeof structuredClone === 'function') return structuredClone(csvProfile);
        return JSON.parse(JSON.stringify(csvProfile));
    }

    _projectedDeltaColumns(legacyData, table) {
        const fields = table.schema.fields.map(f => f.name);
        const time = this._extractColumnAsFloat64(table, 0, 'DOUBLE');
        const variables = new Map();
        for (const [name, variable] of Object.entries(legacyData?.variables || {})) {
            if (variable.kind === 'abscissa' || variable.source === 'derived' || variable.source === 'data-tool') continue;
            const rawName = variable._duckdbCol || name;
            const index = fields.indexOf(rawName);
            if (index < 0) continue;
            const values = variable.dataType === 'string'
                ? this._extractColumnAsStrings(table, index)
                : this._extractColumnAsFloat64(table, index, 'DOUBLE');
            variables.set(name, values);
        }
        return { timeValues: time, variables };
    }

    // The read_csv call for the profile (csvReadCsvSql), every column as
    // text and every repair applied. Without a profile, DuckDB's own sniffer.
    _csvReadExpr(escapedHandle, csvProfile = null, readOptions = {}) {
        if (!csvProfile) return `read_csv_auto('${escapedHandle}', sample_size=20000)`;
        return csvReadCsvSql(escapedHandle, csvProfile, { skip: readOptions.skip, rejectsTable: readOptions.rejectsTable });
    }

    _csvRowFilterSql(csvProfile = null) {
        return csvRowFilterSql(csvProfile);
    }

    _andSql(parts = []) {
        return parts
            .map(part => String(part || '').trim())
            .filter(Boolean)
            .join(' AND ') || 'TRUE';
    }

    // The file's columns as the profile describes them (csvColumnSpecs).
    _csvColumnSpecs(csvProfile, options = {}) {
        return csvColumnSpecs(csvProfile, options);
    }

    /**
     * The aggregates read in one pass over the file before the projection is
     * written: the row count, the time range, and the counts that type every
     * column the reader left on auto (csvColumnTypeScan).
     *
     * One query, because each of them is a pass over the file, and in
     * memory-saving mode a pass over the file is the whole cost: the row
     * count and the time range used to be two queries (or, for the count,
     * skipped), and the type scan a third that only asked about the columns
     * the sample could not type.
     *
     * The sample is the first 100 data rows of the first megabyte
     * (CsvParser.inspectSample). It says nothing about a channel the logger
     * started recording at row 225 (#311), and it says the wrong thing about
     * a column that changes after it — a sensor writing "OFF" until the
     * plant starts, a status that is numeric only during the test. The
     * in-memory reader types a column over every row; this is what makes
     * DuckDB answer the same.
     *
     * Every column is read as VARCHAR and cast in the projection, so the scan
     * only decides what the projection casts — the read above it does not
     * change. The verdict is written onto the profile, so the live-update
     * appends, a later Parquet conversion and a reload of the same profile
     * all agree with it.
     *
     * Returns `{ rows, timeStart, timeEnd }`, or null when the query failed:
     * typing a column is not worth failing a load over, and the caller
     * decides what it cannot do without.
     */
    async _scanCsvLoad(tableName, csvProfile, columnNames, timeInfo, validTimeWhere, query, { format = 'csv' } = {}) {
        // Every aggregate over the rows with a time (FILTER), and in the same
        // pass the count of those without one: the rows the load leaves out,
        // said as the in-memory reader says them (skippedInvalidTimeRows).
        //
        // Whether a row has a time is worked out once for the row, in the
        // subquery, and the counts name that column: written out in each of
        // them it was the whole of the time's SQL three times for every
        // column, 630 000 characters for a file of 126 columns.
        const timedSql = validTimeWhere === 'TRUE' ? '' : validTimeWhere;
        const timed = timedSql ? SCAN_TIMED_COLUMN : '';
        const filter = timed ? ` FILTER (WHERE ${timed})` : '';
        const scanFrom = timedSql ? `(SELECT *, (${timedSql}) AS ${SCAN_TIMED_COLUMN} FROM ${tableName})` : tableName;
        const scan = format === 'csv' && csvProfile ? csvColumnTypeScan(csvProfile, { columnNames, filter: timed }) : null;
        const aggregates = [`COUNT(*)${filter}::BIGINT AS n`];
        if (timed) aggregates.push(`COUNT(*) FILTER (WHERE NOT (${timed}))::BIGINT AS n_untimed`);
        if (!timeInfo?.generated && timeInfo?.sql) {
            aggregates.push(`MIN(${timeInfo.sql})::DOUBLE AS tmin`, `MAX(${timeInfo.sql})::DOUBLE AS tmax`);
        }
        if (scan) aggregates.push(scan.selectList);
        let result = null;
        try {
            result = await query(`SELECT ${aggregates.join(', ')} FROM ${scanFrom}`);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            console.warn('[duckdb] could not scan the file for its row count and column types:', err?.message || err);
            return null;
        }
        const value = (alias) => {
            const raw = result.getChild(alias)?.get(0);
            return raw === null || raw === undefined ? null : Number(raw);
        };
        if (scan) {
            const suspects = applyCsvColumnTypeScan(csvProfile, scan.columns, alias => value(alias) ?? 0);
            await this._rescanCsvColumnTypes(tableName, csvProfile, suspects, validTimeWhere, query);
        }
        return { rows: value('n') ?? 0, invalidTime: value('n_untimed') ?? 0, timeStart: value('tmin'), timeEnd: value('tmax') };
    }

    /**
     * The rows read_csv dropped in the load's pass (ignore_errors), from the
     * rejects table that pass filled, which is then dropped. A row with more
     * or fewer cells than the header is the usual one; the others (a line
     * past the size limit, invalid text) are counted apart. Null when the
     * table cannot be read: the load does not fail over a count.
     */
    async _countCsvRejects(rejectsTable) {
        const table = quoteIdent(rejectsTable);
        const scanTable = quoteIdent(`${rejectsTable}_scan`);
        let counts = null;
        try {
            const result = await this._conn.query(`
                SELECT COUNT(DISTINCT line) FILTER (WHERE error_type IN ('MISSING COLUMNS', 'TOO MANY COLUMNS'))::BIGINT AS cols,
                       COUNT(DISTINCT line) FILTER (WHERE error_type NOT IN ('MISSING COLUMNS', 'TOO MANY COLUMNS'))::BIGINT AS other
                FROM ${table}`);
            counts = {
                columnCount: Number(result.getChild('cols')?.get(0) ?? 0),
                other: Number(result.getChild('other')?.get(0) ?? 0),
            };
        } catch (err) {
            console.warn('[duckdb] could not count the rows the CSV reader dropped:', err?.message || err);
        }
        try {
            await this._conn.query(`DROP TABLE IF EXISTS ${table}`);
            await this._conn.query(`DROP TABLE IF EXISTS ${scanTable}`);
        } catch (_) { /* a temporary table goes with the connection */ }
        return counts;
    }

    /**
     * The scan's second phase: the columns with cells DuckDB's cast refused
     * but which hold a digit, counted again cell by cell (csvColumnTypeRescan).
     * A file of plain numbers has none, and never sends this query.
     */
    async _rescanCsvColumnTypes(tableName, csvProfile, suspects, validTimeWhere, query) {
        const rescan = csvColumnTypeRescan(csvProfile, suspects);
        if (!rescan) return;
        let result = null;
        try {
            result = await query(`SELECT ${rescan.selectList} FROM ${tableName} WHERE ${validTimeWhere}`);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            console.warn('[duckdb] could not re-count the columns with unusual numbers; keeping the sample\'s types:', err?.message || err);
            return;
        }
        applyCsvColumnTypeRescan(csvProfile, rescan.columns, alias => Number(result.getChild(alias)?.get(0) ?? 0));
    }

    /**
     * The type scan alone, over a table that already exists: what a test or a
     * caller without a load in progress asks for. The load itself runs it
     * inside _scanCsvLoad.
     */
    async _scanCsvColumnTypes(tableName, csvProfile, columnNames, validTimeWhere, query) {
        if (!csvProfile) return;
        const scan = csvColumnTypeScan(csvProfile, { columnNames });
        if (!scan) return;
        let result = null;
        try {
            result = await query(`SELECT ${scan.selectList} FROM ${tableName} WHERE ${validTimeWhere}`);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            console.warn('[duckdb] could not scan the file for its column types; keeping the sample\'s types:', err?.message || err);
            return;
        }
        const suspects = applyCsvColumnTypeScan(csvProfile, scan.columns, alias => Number(result.getChild(alias)?.get(0) ?? 0));
        await this._rescanCsvColumnTypes(tableName, csvProfile, suspects, validTimeWhere, query);
    }

    async _parquetRowCountFromMetadata(escapedHandle) {
        try {
            const result = await this._conn.query(`
                SELECT SUM(row_group_num_rows)::BIGINT AS n
                FROM (
                    SELECT DISTINCT row_group_id, row_group_num_rows
                    FROM parquet_metadata('${escapedHandle}')
                )
            `);
            const value = result.getChild('n')?.get(0);
            const count = Number(value);
            return Number.isFinite(count) && count > 0 ? count : null;
        } catch (_) {
            return null;
        }
    }

    _timeInfoFromDuckDbSchema(columnNames, columnTypes) {
        let timeColIndex = columnNames.findIndex(name => TIME_HEADER_RE.test(String(name).trim()));
        if (timeColIndex < 0) {
            const firstType = columnTypes[0] || '';
            if (/INT|BIGINT|DOUBLE|REAL|FLOAT|DECIMAL|NUMERIC|TIMESTAMP|DATE|TIME/.test(firstType)) {
                timeColIndex = 0;
            }
        }
        if (timeColIndex < 0) return null;
        const name = columnNames[timeColIndex];
        const type = columnTypes[timeColIndex] || '';
        const esc = this._quoteIdent(name);
        const timeKind = /TIMESTAMP|DATE|TIME/.test(type) ? 'datetime' : 'numeric';
        return {
            name,
            description: timeKind === 'datetime' ? '[datetime]' : '',
            timeKind,
            sourceNames: [name],
            sql: timeKind === 'datetime' ? `epoch_ms(${esc})::DOUBLE` : esc,
        };
    }

    _timeInfoFromProfile(columnNames, columnTypes, csvProfile) {
        return csvTimeInfoFromProfile(csvProfile, { columnNames, columnTypes });
    }

    _projectionSql(columnNames, timeInfo, csvProfile = null) {
        return csvProjectionSql(csvProfile, timeInfo, { columnNames });
    }

    _numericCastSql(expr, csvProfile = null) {
        return csvNumericCastSql(expr, csvProfile);
    }

    _quoteIdent(name) {
        return `"${String(name ?? '').replace(/"/g, '""')}"`;
    }

    // Whether a variable's values can be read from the file: a column, a lazy
    // Data Tools result over one, or a formula translated to SQL. Anything else
    // exists only over the overview.
    hasSqlValue(variable) {
        if (!(variable?._duckdbCol || variable?._duckdbDataTool || variable?._duckdbExpr)) return false;
        // SQL that reads a sink dropped since (an edit replaced it, the file
        // was reloaded) has nothing to read: the variable keeps its overview
        // until it is rebuilt, rather than every query of the file failing on
        // the missing table.
        for (const window of variable._duckdbWindows || []) {
            if (window?.sink && !this._liveSinks.has(window.sink)) return false;
        }
        return true;
    }

    // The time axis as the raw values the file's time column holds — what
    // variables[timeName].data holds for the overview. Null when the axis is
    // generated from the row number, which only a window over the whole file
    // could reproduce.
    timeValueSql(legacyData) {
        const meta = legacyData?._duckdb;
        if (!meta || meta.generatedTime) return null;
        const escTime = String(meta.timeColumn || '').replace(/"/g, '""');
        return meta.timeExprSql || (legacyData?.metadata?.timeKind === 'datetime'
            ? `epoch_ms("${escTime}")::DOUBLE`
            : `"${escTime}"::DOUBLE`);
    }

    /**
     * The calendar axis an exact analysis (heatmap, temporal profile) buckets
     * by, in epoch ms, as SQL over the file's rows: `{ sql, windows }`, the
     * windows the SQL reads (a row number, for a generated axis) to be carried
     * in the query's FROM (_fromSql). `options.timeSql` is the axis as the
     * panel shows it (PlotManager._lazyCalendarTimeSql); without it, the
     * file's own datetime column. Null when there is no calendar axis.
     */
    _calendarTimeSql(legacyData, options = {}) {
        const given = options.timeSql;
        if (given?.sql) return { sql: given.sql, windows: Array.isArray(given.windows) ? given.windows : [] };
        if (given !== undefined) return null;
        const meta = legacyData?._duckdb;
        if (!meta || meta.generatedTime || legacyData?.metadata?.timeKind !== 'datetime') return null;
        const sql = this.timeValueSql(legacyData);
        return sql ? { sql, windows: [] } : null;
    }

    // The FROM item a query reading `variables` must select from. The file
    // itself, unless one of them is built on a window over the file's rows
    // (a lazy derivative, src/data/lazy-tool-sql.js): then a subquery that
    // computes those windows over every row first, so a time filter in the
    // query narrows the result, not the rows the window sees. Only such queries
    // pay for it — the subquery keeps DuckDB from filtering inside the scan.
    //
    // A variable written by the chunked executor reads a sink (sinkColumn in
    // lazy-tool-sql.js): the sink is joined to the file by position, below
    // the windows, so a window over it sees every row. `rawRowNumber` adds
    // `__omv_raw_rn`, each row's position in the file as read — what a job
    // writes its sink rows against.
    _fromSql(legacyData, variables = [], { rawRowNumber = false } = {}) {
        const meta = legacyData?._duckdb;
        const all = collectWindows(variables);
        const sinks = all.filter(w => w.sink);
        const windows = all.filter(w => !w.sink);
        const from = sinks.length || rawRowNumber
            ? this._joinedRelationSql(meta, sinks, { rawRowNumber })
            : meta.tableName;
        if (!windows.length) return from;
        const tExpr = this.timeValueSql(legacyData);
        return windowedFromSql(from, tExpr ? `${tExpr} IS NOT NULL` : 'TRUE', windows);
    }

    // The file as read, rows the profile filters out included: one row per
    // row of the file, in the file's order. A file that grew by live update
    // has its appended rows after (those were filtered before being stored).
    _rawRelationSql(meta) {
        const read = meta.readExpr || meta.baseTableName || meta.tableName;
        if (!meta.appendTableName) return read;
        return `(SELECT * FROM ${read} UNION ALL SELECT * FROM ${meta.appendTableName})`;
    }

    /**
     * The file with sinks joined by position, then the profile's row filter.
     *
     * The join is on the raw read, not on the file's view: DuckDB runs a
     * POSITIONAL JOIN of two plain scans as a POSITIONAL_SCAN, row beside row
     * with nothing held, but as soon as one side is filtered (the view applies
     * the row filter) it materializes that side. So the sink has a row for
     * every row of the read, and the filter is applied after the join. A sink
     * shorter than the file reads NULL past its end (rows the job had no
     * output for at the tail: filtered or without time).
     */
    _joinedRelationSql(meta, sinks = [], { rawRowNumber = false } = {}) {
        const joins = [...new Set(sinks.map(sink => sink.sink))]
            .map(table => ` POSITIONAL JOIN ${table}`).join('');
        const rowNumber = rawRowNumber ? ', (ROW_NUMBER() OVER () - 1) AS __omv_raw_rn' : '';
        const joined = `(SELECT *${rowNumber} FROM ${this._rawRelationSql(meta)}${joins})`;
        // In row mode the rows are those with a time (enterRowAxis), as in the
        // file's row view.
        const parts = [meta.readWhere, meta.rowAxis?.filtered ? `(${meta.rowAxis.realTime}) IS NOT NULL` : null].filter(Boolean);
        return parts.length ? `(SELECT * FROM ${joined} WHERE ${this._andSql(parts)})` : joined;
    }

    /**
     * The number format a CSV's text columns are translated with, reduced to
     * what csvNumericCastSql reads. Plain data, so it survives the
     * structuredClone of a variable.
     */
    _csvNumberCastFormat(csvProfile, spec = null) {
        return csvProfile ? csvNumberCastFormat(csvProfile, { perCell: spec?.perCell }) : null;
    }

    // A file column read as a DOUBLE: translated from its text when the CSV
    // writes numbers some other way than DuckDB reads them.
    _numericColumnSql(variable, column) {
        return variable?._duckdbNumberFormat
            ? csvNumericCastSql(column, variable._duckdbNumberFormat)
            : `try_cast(${column} AS DOUBLE)`;
    }

    _valueExpressionSql(variable, fallbackName = '', options = {}) {
        // A formula translated to SQL is its own expression over the file's
        // columns (src/expr/sql.js), already a DOUBLE or NULL.
        if (variable?._duckdbExpr) {
            return options.castDouble ? `try_cast((${variable._duckdbExpr}) AS DOUBLE)` : variable._duckdbExpr;
        }
        const column = this._quoteIdent(variable?._duckdbCol || fallbackName || variable?.name);
        // A column held as text with a number format of its own is a number
        // only once translated: as the overview's projection reads it.
        const base = variable?._duckdbNumberFormat ? this._numericColumnSql(variable, column) : column;
        const definition = variable?._duckdbDataTool;
        let expr = base;
        if (definition?.tool === 'removeOutliers' && definition.method === 'bounds') {
            const numericBase = variable?._duckdbNumberFormat ? base : `try_cast(${base} AS DOUBLE)`;
            const predicate = this._boundsPredicateSql(numericBase, definition.params || {});
            if (predicate) {
                expr = `CASE WHEN ${numericBase} IS NULL THEN NULL WHEN ${predicate} THEN ${numericBase} ELSE NULL END`;
            }
        }
        return options.castDouble ? `try_cast((${expr}) AS DOUBLE)` : expr;
    }

    _boundsPredicateSql(baseExpression, params = {}) {
        const clauses = [];
        // An empty bound is open: Number(null) is 0, and would read "no
        // maximum" as a maximum of zero.
        const bound = value => (value === null || value === undefined || value === '' ? NaN : Number(value));
        const lower = bound(params.lower);
        const upper = bound(params.upper);
        if (Number.isFinite(lower)) clauses.push(`${baseExpression} >= ${this._numericLiteral(lower)}`);
        if (Number.isFinite(upper)) clauses.push(`${baseExpression} <= ${this._numericLiteral(upper)}`);
        if (clauses.length >= 2 && lower > upper) return 'FALSE';
        return clauses.join(' AND ');
    }

    // What, beyond its name, decides a variable's values in a cached query.
    // A formula edited under the same name must not be served its old values.
    _dataToolCacheToken(variable) {
        if (variable?._duckdbExpr) return `expr:${variable._duckdbExpr}`;
        const definition = variable?._duckdbDataTool;
        if (!definition) return '';
        return JSON.stringify({
            tool: definition.tool || '',
            method: definition.method || '',
            params: definition.params || {},
            replacement: definition.replacement || '',
        });
    }

    _escapeSqlString(value) {
        return String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "''");
    }

    _overviewSql(tableName, projection, escTime, totalRows, overviewPoints, whereSql = null) {
        const stride = Math.max(1, Math.ceil(totalRows / overviewPoints));
        // Keep first + last + every Nth row by time order. Numbered separately
        // so the result is still ordered by time.
        return `
            WITH projected AS (
                SELECT ${projection}
                FROM ${tableName}
                ${whereSql ? `WHERE ${whereSql}` : ''}
            ),
            numbered AS (
                SELECT *, ROW_NUMBER() OVER (ORDER BY "${escTime}") AS __rn
                FROM projected
            )
            SELECT * EXCLUDE (__rn) FROM numbered
            WHERE __rn = 1 OR __rn = ${totalRows} OR (__rn - 1) % ${stride} = 0
            ORDER BY __rn;
        `;
    }

    _arrowRowsToObjects(table) {
        const rows = [];
        const numRows = table.numRows;
        const fields = table.schema.fields.map(f => f.name);
        for (let i = 0; i < numRows; i++) {
            const row = {};
            for (const name of fields) {
                row[name] = table.getChild(name)?.get(i);
            }
            rows.push(row);
        }
        return rows;
    }

    _buildLegacyFromArrow(table, columnNames, columnTypes, timeColIndex, totalRows, timeInfo = null, sourceInfo = {}) {
        const result = {
            filename: '',
            metadata: {},
            variables: {},
            tree: {},
        };

        const timeName = timeInfo?.name || columnNames[timeColIndex];
        const timeType = columnTypes[timeColIndex];
        const timeData = this._extractColumnAsFloat64(table, timeColIndex, timeType);
        const timeKind = timeInfo?.timeKind || (/TIMESTAMP|DATE|TIME/.test(timeType) ? 'datetime' : 'numeric');
        const datetimeRepeats = timeKind === 'datetime' ? repeatedTimestampSummary(timeData) : null;

        const usedNames = new Set();
        const variablePaths = new Map();
        const csvSpecs = sourceInfo.format === 'csv' ? (this._csvColumnSpecs(sourceInfo.csvProfile) || []) : [];
        const csvDescriptionsByColumn = new Map(csvSpecs.map(spec => [spec.name, String(spec.description || '')]));
        const csvSpecsByName = new Map(csvSpecs.map(spec => [spec.name, spec]));
        const sanitize = (raw) => {
            const base = String(raw ?? '').trim() || `column`;
            return base;
        };

        const timeVar = {
            name: this._uniqueName(sanitize(timeName), usedNames),
            data: timeData,
            description: timeInfo?.description || (timeKind === 'datetime' ? '[datetime]' : ''),
            kind: 'abscissa',
            timeSourceStrategy: timeInfo?.strategy || null,
            dataType: 'real',
            isConstant: false,
            interpolation: 'linear',
            negate: false,
            source: 'csv',
            _duckdbCol: timeInfo?.sourceNames?.[0] || columnNames[timeColIndex],
        };
        if (timeKind === 'datetime') {
            timeVar.timeKind = 'datetime';
            // Reported, not acted on — see repeated-timestamps.js (#154).
            timeVar.timeDisplayMode = 'calendar';
            timeVar.timeOriginMs = timeData.length ? timeData[0] : null;
        } else if (timeKind === 'index') {
            timeVar.timeKind = 'index';
            timeVar.timeDisplayMode = 'index';
            timeVar.timeStepMode = 'index';
        }
        result.variables[timeVar.name] = timeVar;
        usedNames.add(timeVar.name);

        let numTimevarying = 0;
        for (let i = 0; i < columnNames.length; i++) {
            if (i === timeColIndex) continue;
            const colName = sanitize(columnNames[i]);
            const columnPath = sourceInfo.pandasPaths?.get(columnNames[i]) || null;
            const colType = columnTypes[i];
            const isNumeric = /INT|BIGINT|DOUBLE|REAL|FLOAT|DECIMAL|NUMERIC/.test(colType);
            const data = isNumeric
                ? this._extractColumnAsFloat64(table, i, colType)
                : this._extractColumnAsStrings(table, i);
            const uniqueName = this._uniqueName(columnPath?.join('.') || colName, usedNames);
            usedNames.add(uniqueName);
            const isConstant = this._isConstantData(data);
            result.variables[uniqueName] = {
                name: uniqueName,
                data,
                description: csvDescriptionsByColumn.get(columnNames[i]) || '',
                kind: 'variable',
                dataType: isNumeric ? 'real' : 'string',
                isConstant,
                interpolation: 'linear',
                negate: false,
                source: sourceInfo.format === 'parquet' ? 'parquet' : 'csv',
                _duckdbCol: columnNames[i],
            };
            // The file holds this column as text ("8 597", "1,5"); every read
            // of it after the overview has to translate it the way the
            // projection did, or it reads NaN.
            const csvSpec = csvSpecsByName.get(columnNames[i]);
            const csvNumberCast = isNumeric && csvSpec?.readType === 'VARCHAR'
                ? this._csvNumberCastFormat(sourceInfo.csvProfile, csvSpec)
                : null;
            if (csvNumberCast) result.variables[uniqueName]._duckdbNumberFormat = csvNumberCast;
            if (columnPath) {
                result.variables[uniqueName].displayName = columnPath.join('.');
                result.variables[uniqueName].pandas = { columnPath: columnPath.slice() };
                variablePaths.set(uniqueName, columnPath);
            }
            numTimevarying++;
        }

        result.metadata = {
            numVariables: Object.keys(result.variables).length,
            numParams: 0,
            numTimevarying,
            numTimesteps: timeData.length,
            timeStart: timeData.length ? timeData[0] : 0,
            timeEnd: timeData.length ? timeData[timeData.length - 1] : 0,
            csv: sourceInfo.format !== 'parquet',
            format: sourceInfo.format || 'csv',
            delimiter: 'auto',
            hasHeader: true,
            skippedRows: 0,
            skippedRowsAfterHeader: 0,
            timeName: timeVar.name,
            timeKind,
            timeDisplayMode: timeKind === 'datetime' ? 'calendar'
                : timeKind === 'index' ? 'index' : 'numeric',
            timeOriginMs: timeVar.timeOriginMs ?? null,
            timeSourceColumns: timeInfo?.sourceNames?.length ? timeInfo.sourceNames : [timeName],
            datetimeRepeats,
            backend: 'duckdb',
        };

        if (variablePaths.size) {
            result.tree = this._buildColumnPathTree(result.variables, variablePaths);
            result.metadata.pandasMultiIndex = true;
            result.metadata.pandasColumnLevels = Math.max(...[...variablePaths.values()].map(path => path.length));
        } else if (sourceInfo.format === 'csv' || sourceInfo.format === 'parquet') {
            // The same folders the in-memory CSV parser cuts (csv-tree-grouping):
            // a Parquet table, often a converted CSV, has the same flat names.
            const names = Object.keys(result.variables).filter(name => name !== timeVar.name);
            const resolved = resolveCsvGrouping(sourceInfo.csvProfile?.grouping || null, names);
            result.tree = buildCsvTree(result.variables, resolved);
            result.metadata.csvGrouping = resolved;
        } else if (this.structureParser?._buildTree) {
            result.tree = this.structureParser._buildTree(result.variables);
        } else {
            result.tree = this._flatTree(result.variables);
        }
        return result;
    }

    _buildColumnPathTree(variables, variablePaths) {
        const root = { _type: 'root', _name: '', _children: Object.create(null), _variables: Object.create(null) };
        for (const [name, variable] of Object.entries(variables)) {
            const path = variablePaths.get(name);
            if (!path?.length) {
                root._variables[name] = variable;
                continue;
            }
            let node = root;
            for (const part of path.slice(0, -1)) {
                if (!node._children[part]) {
                    node._children[part] = {
                        _type: 'component',
                        _name: part,
                        _fullName: '',
                        _children: Object.create(null),
                        _variables: Object.create(null),
                    };
                }
                node = node._children[part];
            }
            let leaf = path[path.length - 1] || name;
            let suffix = 2;
            while (node._variables[leaf]) leaf = `${path[path.length - 1]} #${suffix++}`;
            node._variables[leaf] = variable;
        }
        return root;
    }

    async _parquetPandasColumnPaths(escapedHandle) {
        try {
            const table = await this._conn.query(`
                SELECT value
                FROM parquet_kv_metadata('${escapedHandle}')
                WHERE CAST(key AS VARCHAR) = 'pandas'
                LIMIT 1
            `);
            const raw = table.getChild('value')?.get(0);
            if (raw == null) return new Map();
            const json = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
            return pandasColumnPaths(JSON.parse(json));
        } catch (_) {
            return new Map();
        }
    }

    _extractColumnAsFloat64(table, idx, type) {
        const child = table.getChildAt(idx);
        if (!child) return new Float64Array(0);
        // TIMESTAMP / DATE / TIME columns: convert to Unix milliseconds.
        if (/TIMESTAMP|DATE|TIME/.test(type)) {
            const arr = new Float64Array(child.length);
            for (let i = 0; i < child.length; i++) {
                const v = child.get(i);
                if (v == null) { arr[i] = NaN; continue; }
                arr[i] = typeof v === 'number' ? v : (v instanceof Date ? v.getTime() : Number(v));
            }
            return arr;
        }
        // Try the typed-array fast path only when Arrow reports no nulls.
        // toArray() drops the validity bitmap for primitive columns, which
        // turns NULL into 0 and creates fake spikes/drops in line plots.
        if (!(Number(child.nullCount) > 0)) {
            try {
                const raw = child.toArray();
                if (raw instanceof Float64Array) return raw;
                if (raw instanceof Float32Array
                    || raw instanceof Int32Array || raw instanceof Uint32Array
                    || raw instanceof Int16Array || raw instanceof Uint16Array
                    || raw instanceof Int8Array  || raw instanceof Uint8Array) {
                    return Float64Array.from(raw);
                }
                if (Array.isArray(raw)) {
                    const arr = new Float64Array(raw.length);
                    for (let i = 0; i < raw.length; i++) arr[i] = raw[i] == null ? NaN : Number(raw[i]);
                    return arr;
                }
            } catch (_) { /* fall through */ }
        } else {
            const withNulls = float64WithNulls(child);
            if (withNulls) return withNulls;
        }
        // Fallback: iterate.
        const arr = new Float64Array(child.length);
        for (let i = 0; i < child.length; i++) {
            const v = child.get(i);
            arr[i] = v == null ? NaN : Number(v);
        }
        return arr;
    }

    _extractColumnAsStrings(table, idx) {
        const child = table.getChildAt(idx);
        if (!child) return [];
        const arr = new Array(child.length);
        for (let i = 0; i < child.length; i++) {
            const v = child.get(i);
            arr[i] = v == null ? '' : String(v);
        }
        return arr;
    }

    _isConstantData(data) {
        if (!data || data.length < 2) return true;
        const first = data[0];
        for (let i = 1; i < data.length; i++) {
            if (data[i] !== first) return false;
        }
        return true;
    }

    _uniqueName(base, used) {
        if (!used.has(base)) return base;
        let i = 2;
        while (used.has(`${base}_${i}`)) i++;
        return `${base}_${i}`;
    }

    _flatTree(variables) {
        const tree = {};
        for (const name of Object.keys(variables)) tree[name] = { _leaf: true, name };
        return tree;
    }

    async shutdown() {
        for (const name of [...this._registered]) await this.unregisterFile(name);
        for (const conn of [...(this._streamConns || [])]) await this._closeStreamConnection(conn);
        try { await this._conn?.close(); } catch (_) { /* ignore */ }
        try { await this._db?.terminate(); } catch (_) { /* ignore */ }
        this._conn = null;
        this._db = null;
        this._initPromise = null;
        // Its tables went with the engine.
        this._liveSinks.clear();
        this.storage = { kind: 'memory', path: null, slot: null, reason: 'notStarted' };
        this._keptTableNames.clear();
        this._keptTablesInUse.clear();
        // A new engine starts without the Parquet reader.
        this._parquetLoaded = false;
    }
}

// A sink that would take the sinks past their budget. The app explains it
// (code SINK_BUDGET) with the numbers it carries.
function sinkBudgetError(budget) {
    const err = new Error(budget.disk
        ? 'The results of the data tools would exceed the disk space the browser grants them.'
        : 'The results of the data tools would exceed the memory set aside for them.');
    err.code = 'SINK_BUDGET';
    err.limit = budget.limit;
    err.used = budget.used;
    err.disk = !!budget.disk;
    return err;
}

// A cancelled conversion is the user's decision, not a failure: the `cancelled`
// flag is what stops the UI turning it into an error dialog.
function conversionCancelled() {
    const err = new Error('Parquet conversion cancelled');
    err.name = 'ConversionCancelledError';
    err.cancelled = true;
    return err;
}

// A DOUBLE column that has NULLs, as a Float64Array with NaN for each NULL,
// read straight from its Arrow buffers: the values and the validity bitmap of
// each chunk. Reading it row by row through `get(i)` costs ~150 ns a row —
// over a second for the all-NULL row-index column of a 10 M-row FFT read
// (#174). Same numbers as that loop: a valid row is its stored double, a NULL
// is NaN. Null (the caller falls back to the loop) for any column that is not
// plain float64 chunks.
function float64WithNulls(child) {
    const chunks = child?.data;
    if (!Array.isArray(chunks) || !chunks.length) return null;
    const total = Number(child.length) || 0;
    const out = new Float64Array(total);
    let at = 0;
    for (const data of chunks) {
        const values = data?.values;
        const n = Number(data?.length) || 0;
        if (at + n > total) return null;
        // Every row NULL: nothing to read, whatever the buffers hold.
        if (n > 0 && Number(data.nullCount) === n) {
            out.fill(NaN, at, at + n);
            at += n;
            continue;
        }
        if (!(values instanceof Float64Array) || values.length < n) return null;
        if (data.stride !== undefined && data.stride !== 1) return null;
        if (!(Number(data.nullCount) > 0)) {
            out.set(values.subarray(0, n), at);
        } else {
            const bitmap = data.nullBitmap;
            if (!bitmap) return null;
            const offset = Number(data.offset) || 0;
            for (let i = 0; i < n; i++) {
                const pos = offset + i;
                out[at + i] = (bitmap[pos >> 3] & (1 << (pos & 7))) !== 0 ? values[i] : NaN;
            }
        }
        at += n;
    }
    return at === total ? out : null;
}
