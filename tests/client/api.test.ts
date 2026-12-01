import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError, setUnauthorizedHandler } from '../../src/client/api.js';

test('401 responses notify the app but login failures do not', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: 'Sign in to continue' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  setUnauthorizedHandler((url) => calls.push(url));

  try {
    await assert.rejects(
      api.pins(),
      (error: unknown) => error instanceof ApiError && error.status === 401,
    );
    assert.deepEqual(calls, ['/api/pins']);

    await assert.rejects(
      api.login('alice', 'wrong'),
      (error: unknown) => error instanceof ApiError && error.status === 401,
    );
    assert.deepEqual(calls, ['/api/pins']);
  } finally {
    setUnauthorizedHandler(null);
    globalThis.fetch = originalFetch;
  }
});
