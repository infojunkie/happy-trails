import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type {
  AlbumSummary,
  GenreFacet,
  LibraryStatus,
} from '../shared/types.js';
import {
  allowlistChangeReasons,
  checkAllowlists,
  createAllowlistWatch,
  type AllowlistCheckResult,
  type AllowlistWatchState,
} from './allowlistWatch.js';
import {
  setArtistAllowlist,
  setSeriesAllowlist,
} from './allowlistState.js';
import { reloadArtistAllowlist } from './artists.js';
import {
  buildEnvironment,
  createBuildLogger,
  resourceSnapshot,
  type BuildLogger,
} from './buildLog.js';
import { config } from './config.js';
import { loadLibraryFingerprint, loadLibraryRows } from './db.js';
import { indexBuildSignature } from './indexMeta.js';
import type {
  IndexWorkerData,
  IndexWorkerMessage,
} from './indexWorkerProtocol.js';
import {
  SqliteIndex,
  type AlbumsQuery,
  type AlbumsResult,
  type ArtistsQuery,
  type ArtistsResult,
  type TracksQuery,
  type TracksResult,
} from './sqlite.js';

/**
 * Prefix for temporary build files and for files left by older versions. The
 * persistent index deliberately does not match it (`happy-trails-index.sqlite`
 * has a dot after "index", not a hyphen), so the startup sweep can remove
 * stale builds without touching the reusable index.
 */
const INDEX_FILE_PREFIX = 'happy-trails-index-';
const INDEX_FILE_NAME = 'happy-trails-index.sqlite';
const INDEX_WORKER_URL = new URL(
  import.meta.url.endsWith('.ts') ? './indexWorker.ts' : './indexWorker.js',
  import.meta.url,
);
/** A hung worker must not leave the library refreshing forever. */
const INDEX_BUILD_TIMEOUT_MS = 10 * 60_000;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Why the persisted index could not be reused at startup. */
type RestoreOutcome = 'reused' | 'memory' | 'missing' | 'incompatible';

/** Startup reasons, phrased like the periodic change-detection reasons. */
const RESTORE_REASONS: Record<Exclude<RestoreOutcome, 'reused'>, string> = {
  memory: 'in-memory index',
  missing: 'no persisted index',
  incompatible: 'persisted index is incomplete or incompatible',
};

/** Shared console line for every rebuild, whether detected or at startup. */
function logRebuild(reasons: readonly string[]): void {
  console.log(`[library] rebuilding index (${reasons.join('; ')})`);
}

/**
 * Owns the current library index.
 *
 * The raw `music` table has hundreds of thousands of rows, so it is aggregated
 * into a SQLite database instead of being queried on every request. The
 * database lives in `INDEX_DB_DIR` (or in memory when that is `:memory:`);
 * FTS5 and ordinary indexes provide search, facets, and sorting. A file-backed
 * index is persisted, reused on the next start when its metadata still
 * matches, and rebuilt off to the side and swapped in atomically when it does
 * not.
 */
export class Library {
  private index: SqliteIndex | null = null;
  private fingerprint: string | null = null;
  private version = 0;
  private lastError: string | null = null;
  private lastCheckedAt: Date | null = null;
  private rebuilding = false;
  private timer: NodeJS.Timeout | null = null;
  private worker: Worker | null = null;
  private buildSignature = '';
  private allowlistWatch: AllowlistWatchState | null = null;
  private lastChangeReasons: string[] = [];

  async start(): Promise<void> {
    this.prepareIndexStorage();
    this.allowlistWatch = createAllowlistWatch({
      artistPath: config.artistAllowlistPath,
      seriesPath: config.seriesAllowlistPath,
    });
    setArtistAllowlist(this.allowlistWatch.artistEntries);
    setSeriesAllowlist(this.allowlistWatch.seriesEntries);
    reloadArtistAllowlist();
    this.buildSignature = indexBuildSignature();
    const log = createBuildLogger(randomUUID(), 'main');
    log.event('build', 'startup', {
      ...buildEnvironment(),
      ...resourceSnapshot(),
    });

    // Reuse the persisted index when it was built by this code and
    // configuration, and let the normal change checker decide whether the
    // database moved while the app was down.
    const restored = this.restoreIndex(log);
    if (restored === 'reused') {
      log.event('build', 'reuse', {
        albums: this.index?.albumCount,
        tracks: this.index?.trackCount,
        version: this.version,
        ...resourceSnapshot(),
      });
      this.schedule(0);
      return;
    }

    const reasons = [RESTORE_REASONS[restored]];
    this.lastChangeReasons = reasons;
    logRebuild(reasons);
    await this.rebuild('startup', log, reasons);
    this.lastCheckedAt = new Date();
    this.schedule(this.index ? config.checkIntervalMs : 15_000);
  }

  stop(): void {
    this.clearTimer();
    if (this.worker) {
      void this.worker.terminate();
      this.worker = null;
    }
    this.index?.close();
    this.index = null;
  }

  status(): LibraryStatus {
    const index = this.index;
    return {
      ready: index !== null,
      albumCount: index?.albumCount ?? 0,
      trackCount: index?.trackCount ?? 0,
      libraryVersion: this.version,
      lastRefreshed: index?.refreshedAt.toISOString() ?? null,
      lastCheckedAt: this.lastCheckedAt?.toISOString() ?? null,
      lastChangeReasons: [...this.lastChangeReasons],
      allowlistWarnings: this.allowlistWarnings(),
      refreshing: this.rebuilding,
      checkIntervalMs: config.checkIntervalMs,
      coverflowIntervalMs: config.coverflowIntervalMs,
      // The API clamps every limit to maxPageSize, so expose the effective
      // value; the client uses it for paging and the Play all queue window.
      pageSize: Math.min(config.defaultPageSize, config.maxPageSize),
      searchHistoryLimit: config.searchHistoryLimit,
      error: this.lastError,
      playbackEnabled: config.dsmUrl !== null,
      nativePlaybackEnabled: config.nativePlaybackEnabled,
      audioStationFallbackEnabled: config.audioStationFallbackEnabled,
      screenWakeLockEnabled: config.screenWakeLockEnabled,
    };
  }

  private allowlistWarnings(): string[] {
    const watch = this.allowlistWatch;
    if (!watch) return [];
    const warnings: string[] = [];
    if (watch.artistMissing) {
      warnings.push(
        `artist allowlist not found${watch.artistPath ? ` (${watch.artistPath})` : ''}`,
      );
    }
    if (watch.seriesMissing) {
      warnings.push(
        `series allowlist not found${watch.seriesPath ? ` (${watch.seriesPath})` : ''}`,
      );
    }
    return warnings;
  }

  genres(): GenreFacet[] {
    return this.index?.genres() ?? [];
  }

  regions(): GenreFacet[] {
    return this.index?.regions() ?? [];
  }

  /** Detected and embedded series, ordered by album count. */
  series(): GenreFacet[] {
    return this.index?.series() ?? [];
  }

  /** Raw album titles that were merged into this album, for track lookup. */
  sourceAlbumsFor(album: string, artist: string): string[] {
    return this.index?.sourceAlbumsFor(album, artist) ?? [album];
  }

  /** Representative file path for the album cover, or null if unknown. */
  coverPathFor(album: string, artist: string): string | null {
    return this.index?.coverPathFor(album, artist) ?? null;
  }

  /** Delimited series keys for an album, or "" when unknown. */
  serieKeysFor(album: string, artist: string): string {
    return this.index?.serieKeysFor(album, artist) ?? '';
  }

  queryAlbums(query: AlbumsQuery): AlbumsResult {
    if (!this.index) throw new Error('Library is not ready');
    return { ...this.index.queryAlbums(query), libraryVersion: this.version };
  }

  queryTracks(query: TracksQuery): TracksResult {
    if (!this.index) throw new Error('Library is not ready');
    return { ...this.index.queryTracks(query), libraryVersion: this.version };
  }

  /** Artists aggregated from the albums matched by an album search. */
  queryArtists(query: ArtistsQuery): ArtistsResult {
    if (!this.index) throw new Error('Library is not ready');
    return { ...this.index.queryArtists(query), libraryVersion: this.version };
  }

  /** Tracks belonging to the albums matched by an album-mode search. */
  queryAlbumTracks(query: TracksQuery): TracksResult {
    if (!this.index) throw new Error('Library is not ready');
    return {
      ...this.index.queryAlbumTracks(query),
      libraryVersion: this.version,
    };
  }

  /**
   * Test hook: pretend a newer snapshot exists without rebuilding. The
   * reported version advances for status and every version-bearing query, so
   * the frontend sees a mismatch and enables its Refresh control.
   */
  fakeVersionBump(): number {
    this.version += 1;
    return this.version;
  }

  /** Full album summary for an opaque key, for the track-list dialog. */
  albumForKey(key: string): AlbumSummary | null {
    return this.index?.albumForKey(key) ?? null;
  }

  /** Whether the album with this key matches an album search query. */
  albumMatchesQuery(key: string, q: string): boolean {
    return this.index?.albumMatchesQuery(key, q) ?? false;
  }

  /**
   * Create the index directory and remove stale build files from a previous
   * process (and files left by older versions, which used unique names). The
   * persistent index and the configured build log are kept so the next start
   * can reuse the index and retain its history.
   */
  private prepareIndexStorage(): void {
    const dir = config.indexDbDir;
    if (dir === null) {
      console.log('[library] index storage: in memory');
      return;
    }

    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    console.log(`[library] index storage: ${dir}`);
    const logFile = path.resolve(config.indexBuildLogFile);
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(INDEX_FILE_PREFIX)) continue;
      const filePath = path.join(dir, name);
      // The configured build log may live in this directory and may also
      // match the prefix; never sweep it away, whatever it is called.
      if (path.resolve(filePath) === logFile) continue;
      try {
        fs.rmSync(filePath, { force: true });
      } catch (error) {
        console.warn(`[library] could not remove stale index file ${name}:`, error);
      }
    }
  }

  /**
   * Adopt the persisted index when it was built by this code and
   * configuration. Returns the reason a full build is needed when the file is
   * not reusable.
   */
  private restoreIndex(logger?: BuildLogger): RestoreOutcome {
    if (config.indexDbDir === null) {
      logger?.event('index', 'restore_check', { result: 'memory' });
      return 'memory';
    }
    const databasePath = this.indexDatabasePath();
    if (!fs.existsSync(databasePath)) {
      logger?.event('index', 'restore_check', {
        result: 'missing',
        databasePath,
      });
      return 'missing';
    }

    const openEnd = logger?.time('index.open_existing', { databasePath });
    const index = SqliteIndex.openExisting(databasePath, this.buildSignature);
    openEnd?.({ restored: index !== null });
    if (!index) {
      logger?.event('index', 'restore_check', {
        result: 'incompatible',
        databasePath,
      });
      return 'incompatible';
    }

    this.index = index;
    this.fingerprint = index.fingerprint;
    this.version = index.version;
    logger?.event('index', 'restore_check', {
      result: 'reused',
      databasePath,
      version: index.version,
      albums: index.albumCount,
      tracks: index.trackCount,
      databaseBytes: index.databaseBytes,
    });
    const memory = process.memoryUsage();
    console.log(
      `[library] version ${index.version}: reused ${index.albumCount} albums ` +
        `and ${index.trackCount} tracks built ${index.refreshedAt.toISOString()} ` +
        `(SQLite ${Math.round(index.databaseBytes / 1024 / 1024)} MB, ` +
        `RSS ${Math.round(memory.rss / 1024 / 1024)} MB)`,
    );
    return 'reused';
  }

  /** Stable path of the persisted index, or `:memory:` in memory mode. */
  private indexDatabasePath(): string {
    const dir = config.indexDbDir;
    if (dir === null) return ':memory:';
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return path.join(dir, INDEX_FILE_NAME);
  }

  /** Unique temporary path for one build, published over the stable path. */
  private buildDatabasePath(): string {
    const dir = config.indexDbDir;
    if (dir === null) return ':memory:';
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return path.join(
      dir,
      `${INDEX_FILE_PREFIX}build-${process.pid}-${randomUUID()}.sqlite`,
    );
  }

  /**
   * Build a new index. In file-backed mode the work happens in a worker
   * thread; `:memory:` databases cannot cross threads and stay in-process.
   */
  private async buildIndex(
    version: number,
    logger?: BuildLogger,
  ): Promise<{
    index: SqliteIndex;
    fingerprint: string;
    builtInWorker: boolean;
  }> {
    if (config.indexDbDir === null) {
      const loadEnd = logger?.time('postgres.load');
      const { albums, tracks, fingerprint } = await loadLibraryRows(
        logger,
      );
      loadEnd?.({
        albums: albums.length,
        tracks: tracks.length,
        ...resourceSnapshot(),
      });
      const index = await SqliteIndex.build(
        albums,
        tracks,
        version,
        ':memory:',
        {
          fingerprint,
          buildSignature: this.buildSignature,
          ...(logger ? { logger } : {}),
        },
      );
      return { index, fingerprint, builtInWorker: false };
    }

    const buildPath = this.buildDatabasePath();
    let index: SqliteIndex | null = null;
    try {
      await this.buildInWorker(buildPath, version, logger);
      const validateEnd = logger?.time('index.validate', {
        buildPath,
      });
      index = SqliteIndex.openExisting(buildPath, this.buildSignature);
      validateEnd?.({ valid: index !== null });
      if (!index) {
        throw new Error('The built index failed validation');
      }
      // Publish atomically. The previous index keeps its open handle while
      // the directory entry is replaced; its connection is closed after the
      // swap in `rebuild()`.
      const publishEnd = logger?.time('index.publish', {
        buildPath,
        databasePath: this.indexDatabasePath(),
      });
      fs.renameSync(buildPath, this.indexDatabasePath());
      publishEnd?.();
      return { index, fingerprint: index.fingerprint, builtInWorker: true };
    } catch (error) {
      index?.persist();
      try {
        fs.rmSync(buildPath, { force: true });
      } catch (cleanupError) {
        console.warn(
          `[library] could not remove incomplete index ${buildPath}:`,
          cleanupError,
        );
      }
      throw error;
    }
  }

  private buildInWorker(
    databasePath: string,
    version: number,
    logger?: BuildLogger,
  ): Promise<Extract<IndexWorkerMessage, { ok: true }>> {
    logger?.event('worker', 'spawn', {
      databasePath,
      version,
      ...resourceSnapshot(),
    });
    const worker = new Worker(INDEX_WORKER_URL, {
      workerData: {
        databasePath,
        version,
        buildSignature: this.buildSignature,
        ...(logger
          ? { buildLog: { run: logger.run, file: logger.file } }
          : {}),
      } satisfies IndexWorkerData,
    });
    this.worker = worker;

    return new Promise((resolve, reject) => {
      let settled = false;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.worker === worker) this.worker = null;
      };

      const timer = setTimeout(() => {
        void worker.terminate();
        finish();
        reject(
          new Error(
            `Index build worker timed out after ${INDEX_BUILD_TIMEOUT_MS} ms`,
          ),
        );
      }, INDEX_BUILD_TIMEOUT_MS);
      timer.unref();

      worker.once('message', (message: IndexWorkerMessage) => {
        if (settled) return;
        if (message.ok) {
          finish();
          resolve(message);
        } else {
          finish();
          reject(new Error(message.error));
        }
      });
      worker.once('error', (error) => {
        if (settled) return;
        finish();
        reject(error);
      });
      worker.once('exit', (code) => {
        if (settled) return;
        finish();
        reject(
          new Error(
            `Index build worker exited with code ${code} before returning a result`,
          ),
        );
      });
    });
  }

  private async rebuild(
    trigger: 'startup' | 'change' | 'retry' = 'change',
    existingLog?: BuildLogger,
    reasons: string[] = [trigger],
  ): Promise<boolean> {
    if (this.rebuilding) return false;
    this.rebuilding = true;
    const started = Date.now();
    const log =
      existingLog ?? createBuildLogger(randomUUID(), 'main');

    try {
      const version = this.version + 1;
      log.event('build', 'trigger', {
        trigger,
        reasons,
        version,
        storage: config.indexDbDir === null ? 'memory' : 'file',
        buildSignature: this.buildSignature,
        ...resourceSnapshot(),
      });
      if (config.indexDbDir !== null) {
        console.log(
          `[library] version ${version}: building index in a worker`,
        );
      }

      const { index, fingerprint, builtInWorker } =
        await this.buildIndex(version, log);

      const previous = this.index;
      this.index = index;
      this.fingerprint = fingerprint;
      this.version = version;
      this.lastError = null;
      previous?.close();
      const memory = process.memoryUsage();
      const storage =
        config.indexDbDir === null
          ? 'in memory'
          : `on disk${builtInWorker ? ', built in a worker' : ''}`;
      const durationMs = Date.now() - started;
      log.event('build', 'success', {
        trigger,
        reasons,
        version,
        durationMs,
        albums: index.albumCount,
        tracks: index.trackCount,
        databaseBytes: index.databaseBytes,
        builtInWorker,
        storage,
        ...resourceSnapshot(),
      });
      console.log(
        `[library] version ${version}: indexed ${index.albumCount} albums ` +
          `and ${index.trackCount} tracks in ${durationMs} ms ` +
          `(SQLite ${Math.round(index.databaseBytes / 1024 / 1024)} MB ` +
          `${storage}, RSS ${Math.round(memory.rss / 1024 / 1024)} MB)`,
      );
      return true;
    } catch (error) {
      this.lastError = describeError(error);
      log.event('build', 'error', {
        trigger,
        reasons,
        durationMs: Date.now() - started,
        message: this.lastError,
        stack: error instanceof Error ? error.stack : undefined,
        ...resourceSnapshot(),
      });
      console.error('[library] rebuild failed:', error);
      return false;
    } finally {
      this.rebuilding = false;
      this.lastCheckedAt = new Date();
    }
  }

  private async checkForChanges(): Promise<void> {
    if (this.rebuilding) return;
    this.lastCheckedAt = new Date();
    const checkStarted = performance.now();

    const reasons: string[] = [];
    let allowlistCheck: AllowlistCheckResult | null = null;
    if (this.allowlistWatch) {
      try {
        allowlistCheck = checkAllowlists(this.allowlistWatch);
      } catch (error) {
        console.warn(
          '[library] allowlist check failed:',
          describeError(error),
        );
      }
    }

    if (allowlistCheck) {
      const previous = this.allowlistWatch;
      if (allowlistCheck.state.artistMissing && !previous?.artistMissing) {
        console.warn(
          `[library] artist allowlist not found` +
            `${previous?.artistPath ? ` (${previous.artistPath})` : ''}; ` +
            'keeping the previously loaded list.',
        );
      } else if (
        !allowlistCheck.state.artistMissing &&
        previous?.artistMissing
      ) {
        console.log(
          `[library] artist allowlist found again` +
            `${previous.artistPath ? ` (${previous.artistPath})` : ''}.`,
        );
      }
      if (allowlistCheck.state.seriesMissing && !previous?.seriesMissing) {
        console.warn(
          `[library] series allowlist not found` +
            `${previous?.seriesPath ? ` (${previous.seriesPath})` : ''}; ` +
            'keeping the previously loaded list.',
        );
      } else if (
        !allowlistCheck.state.seriesMissing &&
        previous?.seriesMissing
      ) {
        console.log(
          `[library] series allowlist found again` +
            `${previous.seriesPath ? ` (${previous.seriesPath})` : ''}.`,
        );
      }

      if (allowlistCheck.changed.length === 0) {
        // Hash-only edits (whitespace, blank lines) update the snapshot
        // without rebuilding.
        this.allowlistWatch = allowlistCheck.state;
      } else {
        setArtistAllowlist(allowlistCheck.state.artistEntries);
        setSeriesAllowlist(allowlistCheck.state.seriesEntries);
        reloadArtistAllowlist();
        this.buildSignature = indexBuildSignature();
        reasons.push(
          ...allowlistChangeReasons(
            allowlistCheck.changed,
            allowlistCheck.state,
          ),
        );
      }
    }

    try {
      const current = await loadLibraryFingerprint();
      const databaseChanged =
        this.index === null || current !== this.fingerprint;
      if (databaseChanged) {
        reasons.push(
          this.index === null
            ? 'no index available'
            : 'database fingerprint changed',
        );
      }
      if (reasons.length === 0) {
        this.lastError = null;
        return;
      }

      this.lastChangeReasons = reasons;
      const log = createBuildLogger(randomUUID(), 'main');
      log.event('build', 'change_detected', {
        reasons,
        databaseChanged,
        allowlistChanges: allowlistCheck?.changed ?? [],
        fingerprintCheckMs: Math.round(performance.now() - checkStarted),
        ...resourceSnapshot(),
      });
      logRebuild(reasons);
      const ok = await this.rebuild(
        this.index ? 'change' : 'retry',
        log,
        reasons,
      );
      // Keep the previous hashes until the rebuild succeeds so a failed
      // rebuild is retried on the next interval.
      if (ok && allowlistCheck && allowlistCheck.changed.length > 0) {
        this.allowlistWatch = allowlistCheck.state;
      }
    } catch (error) {
      this.lastError = describeError(error);
      console.error('[library] change check failed:', error);
      this.lastCheckedAt = new Date();
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delay: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.checkForChanges().finally(() => {
        this.schedule(this.index ? config.checkIntervalMs : 15_000);
      });
    }, delay);
    this.timer.unref();
  }
}

export const library = new Library();
