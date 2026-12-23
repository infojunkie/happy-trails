import { parentPort, workerData } from 'node:worker_threads';
import {
  buildEnvironment,
  createBuildLogger,
  resourceSnapshot,
} from './buildLog.js';
import { loadLibraryRows, pool } from './db.js';
import type {
  IndexWorkerData,
  IndexWorkerMessage,
} from './indexWorkerProtocol.js';
import { SqliteIndex } from './sqlite.js';

/**
 * Build a file-backed index off the main thread. The worker owns its own
 * PostgreSQL pool and writes a new SQLite file; the main thread keeps serving
 * the previous index and publishes the new file when this worker succeeds.
 */
async function main(): Promise<void> {
  const { databasePath, version, buildSignature, buildLog } =
    workerData as IndexWorkerData;
  const log = buildLog
    ? createBuildLogger(buildLog.run, 'worker', buildLog.file)
    : null;
  const started = performance.now();
  let message: IndexWorkerMessage | undefined;
  log?.event('build', 'worker_start', {
    version,
    ...buildEnvironment(),
    ...resourceSnapshot(),
  });

  try {
    const loadEnd = log?.time('postgres.load');
    const { albums, tracks, fingerprint, watermark } = await loadLibraryRows(
      log ?? undefined,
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
      databasePath,
      {
        fingerprint,
        buildSignature,
        watermark,
        ...(log ? { logger: log } : {}),
      },
    );
    message = { ok: true };
    // Keep the file for the main thread; close only this connection.
    index.persist();
  } catch (error) {
    message = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
    log?.event('build', 'worker_error', {
      durationMs: Math.round(performance.now() - started),
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
      ...resourceSnapshot(),
    });
  } finally {
    const poolEnd = log?.time('postgres.pool_end');
    await pool.end().catch(() => undefined);
    poolEnd?.();
    log?.event('build', 'worker_end', {
      ok: message?.ok === true,
      durationMs: Math.round(performance.now() - started),
      ...resourceSnapshot(),
    });
  }

  parentPort?.postMessage(
    message ?? { ok: false, error: 'Index builder produced no result' },
  );
  parentPort?.close();
}

void main().catch((error: unknown) => {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
  parentPort?.close();
});
