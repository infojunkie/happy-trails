import { app } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { library } from './library.js';
import { listenOnFirstFreePort } from './listen.js';
import { installFakeRefreshSignal } from './signals.js';
import { userSessions } from './userSessions.js';

async function main(): Promise<void> {
  console.log(`[server] pid ${process.pid}`);
  // Listen before the index is ready so /api/status and the static UI are
  // available while a first build runs (a persisted index is usually ready
  // immediately). Data endpoints return 503 until `ready` is true. If the
  // database is down, Library keeps retrying in the background and the UI
  // shows the error. If PORT is taken, the next free port is used so a second
  // local instance can start without editing .env.
  const { server, port } = await listenOnFirstFreePort(
    app,
    config.host,
    config.port,
  );
  if (port !== config.port) {
    console.warn(
      `[server] port ${config.port} is in use; using ${port} instead`,
    );
  }
  console.log(
    `[server] happy-trails listening at http://${config.host}:${port}`,
  );

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    userSessions.flush();
    library.stop();
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    // Do not hang forever on keep-alive connections.
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  installFakeRefreshSignal(library);

  try {
    await library.start();
  } catch (error) {
    // Index storage setup failures (directory creation or signature hashing)
    // are configuration errors; build failures are reported through
    // /api/status and retried.
    console.error('[server] failed to start the library:', error);
    server.close(() => process.exit(1));
    setTimeout(() => process.exit(1), 5000).unref();
  }
}

void main().catch((error: unknown) => {
  console.error('[server] failed to start:', error);
  process.exit(1);
});
