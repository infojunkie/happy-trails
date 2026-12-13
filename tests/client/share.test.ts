import assert from 'node:assert/strict';
import test from 'node:test';
import { shareLink, type ShareEnvironment } from '../../src/client/share.js';

const payload = {
  title: 'Abbey Road — The Beatles',
  url: 'https://share.example/album/abc',
};

test('native share is used when available', async () => {
  const calls: ShareData[] = [];
  const environment: ShareEnvironment = {
    share: async (data) => {
      calls.push(data);
    },
  };

  assert.equal(await shareLink(payload, environment), 'shared');
  assert.deepEqual(calls, [
    { title: payload.title, url: payload.url },
  ]);
});

test('optional text is forwarded to the native share sheet', async () => {
  const calls: ShareData[] = [];
  const environment: ShareEnvironment = {
    share: async (data) => {
      calls.push(data);
    },
  };

  await shareLink({ ...payload, text: 'Listen to this' }, environment);
  assert.equal(calls[0]?.text, 'Listen to this');
});

test('cancelling the native sheet does not fall back to copying', async () => {
  let copied = false;
  const environment: ShareEnvironment = {
    share: async () => {
      throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    },
    clipboard: {
      async writeText() {
        copied = true;
      },
    },
  };

  assert.equal(await shareLink(payload, environment), 'cancelled');
  assert.equal(copied, false);
});

test('a failed native share falls back to the clipboard', async () => {
  let copied = '';
  const environment: ShareEnvironment = {
    share: async () => {
      throw new Error('share unavailable');
    },
    clipboard: {
      async writeText(text) {
        copied = text;
      },
    },
  };

  assert.equal(await shareLink(payload, environment), 'copied');
  assert.equal(copied, payload.url);
});

test('the clipboard is used when native share is unavailable', async () => {
  let copied = '';
  const environment: ShareEnvironment = {
    clipboard: {
      async writeText(text) {
        copied = text;
      },
    },
  };

  assert.equal(await shareLink(payload, environment), 'copied');
  assert.equal(copied, payload.url);
});

test('the legacy copy path runs when the clipboard rejects', async () => {
  let fallback = '';
  const environment: ShareEnvironment = {
    clipboard: {
      async writeText() {
        throw new Error('denied');
      },
    },
    copyFallback(text) {
      fallback = text;
      return true;
    },
  };

  assert.equal(await shareLink(payload, environment), 'copied');
  assert.equal(fallback, payload.url);
});

test('failure is reported when every path fails', async () => {
  const environment: ShareEnvironment = {
    clipboard: {
      async writeText() {
        throw new Error('denied');
      },
    },
    copyFallback: () => false,
  };

  assert.equal(await shareLink(payload, environment), 'failed');
});
