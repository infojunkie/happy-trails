import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request, Response } from 'express';
import {
  DsmClient,
  type DsmSessionSnapshot,
} from '../../src/server/dsm.js';
import { UserSessionStore } from '../../src/server/userSessions.js';

const DSM_URL = 'https://dsm.example';
const NOW = Date.parse('2026-01-01T00:00:00.000Z');

class FakeDsmClient {
  constructor(private readonly snapshot: DsmSessionSnapshot) {}

  async connect(): Promise<string> {
    return this.snapshot.account;
  }

  exportSession(): DsmSessionSnapshot {
    return { ...this.snapshot };
  }
}

function sessionRequest(sessionId: string): Request {
  return {
    headers: { cookie: `mw_session=${sessionId}` },
  } as Request;
}

test('sessions persist token-only metadata and restore across restarts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-sessions-'));
  try {
    const file = path.join(dir, 'happy-trails-sessions.json');
    const snapshot: DsmSessionSnapshot = {
      token: 'dsm-token-123',
      cookie: 'id=dsm-cookie',
      account: 'alice',
      sid: 'dsm-sid',
    };
    const created = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => NOW,
      createClient: (settings) => {
        assert.equal(settings.user, 'alice');
        assert.equal(settings.pass, 'secret-password');
        return new FakeDsmClient(snapshot) as unknown as DsmClient;
      },
    });
    const { sessionId, account } = await created.login(
      'alice',
      'secret-password',
    );
    assert.equal(account, 'alice');

    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /secret-password/);
    assert.doesNotMatch(raw, /"pass"/);
    assert.match(raw, /dsm-token-123/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    let restoredSnapshot: DsmSessionSnapshot | null = null;
    const restored = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => NOW,
      restoreClient: (_settings, restored) => {
        restoredSnapshot = restored;
        return new FakeDsmClient(restored) as unknown as DsmClient;
      },
    });
    const session = restored.get(sessionRequest(sessionId));
    assert.ok(session);
    assert.equal(session.account, 'alice');
    assert.equal(session.expiresAt, NOW + 8 * 60 * 60_000);
    assert.deepEqual(restoredSnapshot, snapshot);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('session renewal is flushed and logout removes the persisted session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-sessions-'));
  try {
    const file = path.join(dir, 'sessions.json');
    const snapshot: DsmSessionSnapshot = {
      token: 'token',
      cookie: 'cookie',
      account: 'alice',
    };
    let now = NOW;
    const store = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => now,
      saveDebounceMs: 60_000,
      createClient: () => new FakeDsmClient(snapshot) as unknown as DsmClient,
    });
    const { sessionId } = await store.login('alice', 'pw');

    now += 60 * 60_000;
    const cookieCalls: Array<{ name: string; value: string }> = [];
    const response = {
      cookie: (name: string, value: string) => {
        cookieCalls.push({ name, value });
      },
    } as unknown as Response;
    assert.ok(store.touch(sessionRequest(sessionId), response));
    assert.deepEqual(cookieCalls, [{ name: 'mw_session', value: sessionId }]);
    store.flush();

    const persisted = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      sessions: Array<{ expiresAt: number }>;
    };
    assert.equal(persisted.sessions.length, 1);
    assert.equal(persisted.sessions[0]?.expiresAt, now + 8 * 60 * 60_000);

    store.destroy(sessionRequest(sessionId));
    const afterLogout = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      sessions: unknown[];
    };
    assert.equal(afterLogout.sessions.length, 0);
    assert.equal(store.get(sessionRequest(sessionId)), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('expired, mismatched, and corrupt session files are ignored safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ht-sessions-'));
  try {
    const file = path.join(dir, 'sessions.json');
    const snapshot: DsmSessionSnapshot = {
      token: 'token',
      cookie: 'cookie',
      account: 'alice',
    };
    const created = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => NOW,
      createClient: () => new FakeDsmClient(snapshot) as unknown as DsmClient,
    });
    const { sessionId } = await created.login('alice', 'pw');
    const request = sessionRequest(sessionId);

    const expired = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => NOW + 8 * 60 * 60_000 + 1,
      restoreClient: (_settings, restored) =>
        new FakeDsmClient(restored) as unknown as DsmClient,
    });
    assert.equal(expired.get(request), null);

    const otherDsm = new UserSessionStore({
      storeFile: file,
      dsmUrl: 'https://other-dsm.example',
      now: () => NOW,
      restoreClient: (_settings, restored) =>
        new FakeDsmClient(restored) as unknown as DsmClient,
    });
    assert.equal(otherDsm.get(request), null);

    fs.writeFileSync(file, '{not json', { mode: 0o600 });
    const corrupt = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      now: () => NOW,
      restoreClient: (_settings, restored) =>
        new FakeDsmClient(restored) as unknown as DsmClient,
    });
    assert.equal(corrupt.get(request), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DsmClient restores a token-only session without a password', async () => {
  const snapshot: DsmSessionSnapshot = {
    token: 'token',
    cookie: 'cookie=value',
    account: 'alice',
    sid: 'sid',
  };
  const client = new DsmClient(
    {
      url: DSM_URL,
      user: 'alice',
      pass: '',
      timeoutMs: 1_000,
      rejectUnauthorized: false,
    },
    snapshot,
  );
  assert.equal(await client.connect(), 'alice');
  assert.deepEqual(client.exportSession(), snapshot);
});
