import assert from 'node:assert/strict';
import test from 'node:test';
import { installFakeRefreshSignal } from '../../src/server/signals.js';

test('SIGUSR2 handler bumps the library version', () => {
  let bumps = 0;
  let registered: string | null = null;
  let handler: (() => void) | null = null;
  const logs: string[] = [];

  installFakeRefreshSignal(
    {
      fakeVersionBump() {
        bumps += 1;
        return 4 + bumps;
      },
    },
    {
      on(event, listener) {
        registered = event;
        handler = listener;
      },
    },
    (message) => logs.push(message),
  );

  assert.equal(registered, 'SIGUSR2');
  assert.equal(typeof handler, 'function');
  handler!();
  assert.equal(bumps, 1);
  assert.deepEqual(logs, [
    '[server] SIGUSR2 received: faking library version 5',
  ]);

  handler!();
  assert.equal(bumps, 2);
});
