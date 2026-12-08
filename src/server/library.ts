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

  async start(): Promise<void> {
    this.prepareIndexStorage();
    this.buildSignature = indexBuildSignature();
    const log = createBuildLogger(randomUUID(), 'main');
    log.event('build', 'startup', {
      ...buildEnvironment(),
      ...resourceSnapshot(),
    });

    // Reuse the persisted index when it was built by this code and
    // configuration, and let the normal change checker decide whether the
    // database moved while the app was down.
    if (this.restoreIndex(log)) {
      log.event('build', 'reuse', {
        albums: this.index?.albumCount,
        tracks: this.index?.trackCount,
        version: this.version,
        ...resourceSnapshot(),
      });
      this.schedule(0);
      return;
    }

    await this.rebuild('startup', log);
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
    return this.index.queryAlbums(query);
  }

  queryTracks(query: TracksQuery): TracksResult {
    if (!this.index) throw new Error('Library is not ready');
    return this.index.queryTracks(query);
  }

  /** Artists aggregated from the albums matched by an album search. */
  queryArtists(query: ArtistsQuery): ArtistsResult {
    if (!this.index) throw new Error('Library is not ready');
    return this.index.queryArtists(query);
  }

  /** Tracks belonging to the albums matched by an album-mode search. */
  queryAlbumTracks(query: TracksQuery): TracksResult {
    if (!this.index) throw new Error('Library is not ready');
    return this.index.queryAlbumTracks(query);
  }

  /** Full album summary for an opaque key, for the track-list dialog. */
  albumForKey(key: string): AlbumSummary | null {
    return this.index?.albumForKey(key) ?? null;
  }

  /**
   * Create the index directory and remove stale build files from a previous
   * process (and files left by older versions, which used unique names). The
   * persistent index itself is kept so the next start can reuse it.
   */
  private prepareIndexStorage(): void {
    const dir = config.indexDbDir;
    if (dir === null) {
      console.log('[library] index storage: in memory');
      return;
    }

    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    console.log(`[library] index storage: ${dir}`);
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(INDEX_FILE_PREFIX)) continue;
      try {
        fs.rmSync(path.join(dir, name), { force: true });
      } catch (error) {
        console.warn(`[library] could not remove stale index file ${name}:`, error);
      }
    }
  }

  /**
   * Adopt the persisted index when it was built by this code and
   * configuration. Returns false when there is no usable file, in which case
   * the caller performs a full build.
   */
  private restoreIndex(logger?: BuildLogger): boolean {
    if (config.indexDbDir === null) {
      logger?.event('index', 'restore_check', { result: 'memory' });
      return false;
    }
    const databasePath = this.indexDatabasePath();
    if (!fs.existsSync(databasePath)) {
      logger?.event('index', 'restore_check', {
        result: 'missing',
        databasePath,
      });
      return false;
    }

    const openEnd = logger?.time('index.open_existing', { databasePath });
    const index = SqliteIndex.openExisting(databasePath, this.buildSignature);
    openEnd?.({ restored: index !== null });
    if (!index) {
      logger?.event('index', 'restore_check', {
        result: 'incompatible',
        databasePath,
      });
      console.warn(
        `[library] existing index ${databasePath} is incomplete or incompatible; rebuilding`,
      );
      return false;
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
    return true;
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
  ): Promise<void> {
    if (this.rebuilding) return;
    this.rebuilding = true;
    const started = Date.now();
    const log =
      existingLog ?? createBuildLogger(randomUUID(), 'main');

    try {
      const version = this.version + 1;
      log.event('build', 'trigger', {
        trigger,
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
    } catch (error) {
      this.lastError = describeError(error);
      log.event('build', 'error', {
        trigger,
        durationMs: Date.now() - started,
        message: this.lastError,
        stack: error instanceof Error ? error.stack : undefined,
        ...resourceSnapshot(),
      });
      console.error('[library] rebuild failed:', error);
    } finally {
      this.rebuilding = false;
      this.lastCheckedAt = new Date();
    }
  }

  private async checkForChanges(): Promise<void> {
    if (this.rebuilding) return;
    this.lastCheckedAt = new Date();

    try {
      const checkStarted = performance.now();
      const current = await loadLibraryFingerprint();
      if (this.index && current === this.fingerprint) {
        this.lastError = null;
        return;
      }

      const log = createBuildLogger(randomUUID(), 'main');
      log.event('build', 'fingerprint_change', {
        hadIndex: this.index !== null,
        fingerprintCheckMs: Math.round(performance.now() - checkStarted),
        ...resourceSnapshot(),
      });
      console.log('[library] change detected; rebuilding index');
      await this.rebuild(this.index ? 'change' : 'retry', log);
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
