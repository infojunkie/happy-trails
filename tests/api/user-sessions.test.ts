import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Request } from 'express';
import {
  DsmClient,
  DsmError,
  isDsmSessionRejected,
  type DsmSessionSnapshot,
} from '../../src/server/dsm.js';
import {
  SESSION_COOKIE_MAX_AGE_MS,
  UserSessionStore,
} from '../../src/server/userSessions.js';

const DSM_URL = 'https://dsm.example';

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
    assert.equal(
      (
        created.cookieOptions(
          { secure: false } as unknown as Request,
        ) as { maxAge: number }
      ).maxAge,
      SESSION_COOKIE_MAX_AGE_MS,
    );

    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /secret-password/);
    assert.doesNotMatch(raw, /"pass"/);
    assert.match(raw, /dsm-token-123/);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const persisted = JSON.parse(raw) as {
      sessions: Array<Record<string, unknown>>;
    };
    assert.equal(persisted.sessions.length, 1);
    assert.equal('expiresAt' in (persisted.sessions[0] ?? {}), false);

    let restoredSnapshot: DsmSessionSnapshot | null = null;
    const restored = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      restoreClient: (_settings, restored) => {
        restoredSnapshot = restored;
        return new FakeDsmClient(restored) as unknown as DsmClient;
      },
    });
    const session = restored.get(sessionRequest(sessionId));
    assert.ok(session);
    assert.equal(session.account, 'alice');
    assert.deepEqual(restoredSnapshot, snapshot);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions ignore legacy expiry, mismatched DSM URLs, and corrupt files', async () => {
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
      createClient: () => new FakeDsmClient(snapshot) as unknown as DsmClient,
    });
    const { sessionId } = await created.login('alice', 'pw');

    // A record written by an older version that had an expiry is accepted;
    // the expiry is ignored because Synology decides token validity.
    const legacy = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      sessions: Array<Record<string, unknown>>;
    };
    const legacyRecord = legacy.sessions[0];
    assert.ok(legacyRecord);
    legacyRecord.expiresAt = Date.parse('2020-01-01T00:00:00.000Z');
    fs.writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });

    const restored = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
      restoreClient: (_settings, restored) =>
        new FakeDsmClient(restored) as unknown as DsmClient,
    });
    const request = sessionRequest(sessionId);
    assert.equal(restored.get(request)?.account, 'alice');

    restored.destroy(request);
    assert.equal(restored.get(request), null);
    const afterLogout = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      sessions: unknown[];
    };
    assert.equal(afterLogout.sessions.length, 0);

    const otherDsm = new UserSessionStore({
      storeFile: file,
      dsmUrl: 'https://other-dsm.example',
      restoreClient: (_settings, restored) =>
        new FakeDsmClient(restored) as unknown as DsmClient,
    });
    assert.equal(otherDsm.get(request), null);

    fs.writeFileSync(file, '{not json', { mode: 0o600 });
    const corrupt = new UserSessionStore({
      storeFile: file,
      dsmUrl: DSM_URL,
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

test('DSM session rejection classification', () => {
  assert.equal(isDsmSessionRejected(new DsmError('expired', 105)), true);
  assert.equal(
    isDsmSessionRejected(new DsmError('bad credentials', 400, true)),
    true,
  );
  assert.equal(
    isDsmSessionRejected(
      new DsmError('no renewal password', undefined, true),
    ),
    true,
  );
  assert.equal(
    isDsmSessionRejected(new DsmError('non-auth 400', 400)),
    false,
  );
  assert.equal(isDsmSessionRejected(new DsmError('network failure')), false);
  assert.equal(isDsmSessionRejected(new Error('network failure')), false);
});
