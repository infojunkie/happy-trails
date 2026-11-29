import { parentPort, workerData } from 'node:worker_threads';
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
  const { databasePath, version, buildSignature } =
    workerData as IndexWorkerData;
  let message: IndexWorkerMessage | undefined;

  try {
    const { albums, tracks, fingerprint } = await loadLibraryRows();
    const index = await SqliteIndex.build(
      albums,
      tracks,
      version,
      databasePath,
      { fingerprint, buildSignature },
    );
    message = { ok: true };
    // Keep the file for the main thread; close only this connection.
    index.persist();
  } catch (error) {
    message = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await pool.end().catch(() => undefined);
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
