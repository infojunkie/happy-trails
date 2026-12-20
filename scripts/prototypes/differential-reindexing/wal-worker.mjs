import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const db = new DatabaseSync(workerData.file);
db.exec('PRAGMA busy_timeout = 5000');

parentPort.on('message', (message) => {
  try {
    if (message.op === 'begin-update') {
      db.exec('BEGIN IMMEDIATE');
      db.prepare('UPDATE t SET v = ? WHERE id <= ?').run(
        message.value,
        message.upTo,
      );
      parentPort.postMessage({ phase: 'updated' });
    } else if (message.op === 'commit') {
      db.exec('COMMIT');
      parentPort.postMessage({ phase: 'committed' });
    } else if (message.op === 'rollback') {
      db.exec('ROLLBACK');
      parentPort.postMessage({ phase: 'rolled-back' });
    } else if (message.op === 'quit') {
      db.close();
      parentPort.postMessage({ phase: 'closed' });
      parentPort.close();
    }
  } catch (error) {
    parentPort.postMessage({
      phase: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
});
