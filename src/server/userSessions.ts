import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { config } from './config.js';
import {
  DsmClient,
  type DsmSessionSnapshot,
  type DsmSettings,
} from './dsm.js';

const SESSION_COOKIE = 'mw_session';
const SESSION_TTL_MS = 8 * 60 * 60_000;
const CLEANUP_INTERVAL_MS = 10 * 60_000;
const SESSION_STORE_VERSION = 1;
const SESSION_FILE_MAX_BYTES = 5 * 1024 * 1024;
const SAVE_DEBOUNCE_MS = 5_000;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{16,512}$/;

export interface UserSession {
  client: DsmClient;
  account: string;
  expiresAt: number;
}

export interface UserSessionStoreOptions {
  /** Override the persisted file path; null disables disk persistence. */
  storeFile?: string | null;
  /** Override the configured DSM URL (used by tests). */
  dsmUrl?: string | null;
  now?: () => number;
  saveDebounceMs?: number;
  createClient?: (settings: DsmSettings) => DsmClient;
  restoreClient?: (
    settings: DsmSettings,
    snapshot: DsmSessionSnapshot,
  ) => DsmClient;
}

interface PersistedSessionRecord {
  id: string;
  account: string;
  expiresAt: number;
  dsmUrl: string;
  dsm: DsmSessionSnapshot;
}

interface PersistedSessionFile {
  version: number;
  sessions: PersistedSessionRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSnapshot(value: unknown): DsmSessionSnapshot | null {
  if (!isRecord(value)) return null;
  const { token, cookie, account, sid } = value;
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    typeof cookie !== 'string' ||
    typeof account !== 'string' ||
    account.length === 0 ||
    (sid !== undefined && typeof sid !== 'string')
  ) {
    return null;
  }
  return {
    token,
    cookie,
    account,
    ...(typeof sid === 'string' && sid ? { sid } : {}),
  };
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

/**
 * Per-browser DSM sessions established with the user's own credentials.
 * Passwords are never written to disk or returned to the browser; the
 * DsmClient holds them in memory only so it can renew an expired token.
 *
 * On disk only the session id, account, expiry, DSM URL and token-only DSM
 * session metadata (token/cookie/SID) are persisted, in a mode-0600 file with
 * atomic replacement. A restored session uses its saved token until it
 * expires; if the DSM token is rejected, the user must sign in again because
 * the password is not persisted.
 */
export class UserSessionStore {
  readonly cookieName = SESSION_COOKIE;
  private readonly sessions = new Map<string, UserSession>();
  private readonly timer: NodeJS.Timeout;
  private readonly storeFile: string | null;
  private readonly dsmUrl: string | null;
  private readonly now: () => number;
  private readonly saveDebounceMs: number;
  private readonly createClient: (settings: DsmSettings) => DsmClient;
  private readonly restoreClient: (
    settings: DsmSettings,
    snapshot: DsmSessionSnapshot,
  ) => DsmClient;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(options: UserSessionStoreOptions = {}) {
    this.storeFile =
      options.storeFile !== undefined
        ? options.storeFile
        : config.sessionStoreFile;
    this.dsmUrl =
      options.dsmUrl !== undefined ? options.dsmUrl : config.dsmUrl;
    this.now = options.now ?? Date.now;
    this.saveDebounceMs = options.saveDebounceMs ?? SAVE_DEBOUNCE_MS;
    this.createClient =
      options.createClient ??
      ((settings) => new DsmClient(settings));
    this.restoreClient =
      options.restoreClient ??
      ((settings, snapshot) => new DsmClient(settings, snapshot));
    this.loadPersistedSessions();
    this.timer = setInterval(() => this.cleanup(), CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  get enabled(): boolean {
    return this.dsmUrl !== null;
  }

  async login(
    username: string,
    password: string,
  ): Promise<{ sessionId: string; account: string }> {
    const url = this.dsmUrl;
    if (!url) throw new Error('Synology DSM URL is not configured');

    const client = this.createClient({
      url,
      user: username,
      pass: password,
      timeoutMs: config.dsmTimeoutMs,
      rejectUnauthorized: config.dsmRejectUnauthorized,
    });
    const account = await client.connect();

    const sessionId = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(sessionId, {
      client,
      account,
      expiresAt: this.now() + SESSION_TTL_MS,
    });
    this.persistNow();
    return { sessionId, account };
  }

  get(req: Request): UserSession | null {
    const sessionId = cookieValue(req, SESSION_COOKIE);
    if (!sessionId) return null;

    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (session.expiresAt <= this.now()) {
      this.sessions.delete(sessionId);
      this.scheduleSave();
      return null;
    }
    return session;
  }

  /**
   * Sliding renewal for real user activity. The session expiry moves forward
   * and the browser cookie is reissued, so an active page does not log out
   * after the idle timeout. Status/session polls deliberately use get() and
   * do not call this.
   */
  touch(req: Request, res: Response): UserSession | null {
    const session = this.get(req);
    if (!session) return null;

    const sessionId = cookieValue(req, SESSION_COOKIE);
    session.expiresAt = this.now() + SESSION_TTL_MS;
    if (sessionId) {
      res.cookie(SESSION_COOKIE, sessionId, this.cookieOptions(req));
    }
    this.scheduleSave();
    return session;
  }

  destroy(req: Request): void {
    const sessionId = cookieValue(req, SESSION_COOKIE);
    if (sessionId && this.sessions.delete(sessionId)) {
      this.persistNow();
    }
  }

  /** Flush any debounced expiry update, for example during shutdown. */
  flush(): void {
    this.persistNow();
  }

  cookieOptions(req: Request) {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: req.secure,
      path: '/',
      maxAge: SESSION_TTL_MS,
    };
  }

  clearCookieOptions(req: Request) {
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: req.secure,
      path: '/',
    };
  }

  private restoredSettings(account: string): DsmSettings {
    return {
      url: this.dsmUrl ?? '',
      // A restored token-only client has no password to re-login with.
      user: account,
      pass: '',
      timeoutMs: config.dsmTimeoutMs,
      rejectUnauthorized: config.dsmRejectUnauthorized,
    };
  }

  private loadPersistedSessions(): void {
    const file = this.storeFile;
    if (!file || !this.dsmUrl) return;

    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > SESSION_FILE_MAX_BYTES) {
        console.warn('[sessions] persisted session file is not a regular file; ignoring');
        return;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[sessions] could not inspect persisted sessions:', error);
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch {
      console.warn('[sessions] persisted session file is invalid; ignoring');
      return;
    }
    if (!isRecord(parsed) || parsed.version !== SESSION_STORE_VERSION) return;
    if (!Array.isArray(parsed.sessions)) return;

    const now = this.now();
    for (const candidate of parsed.sessions) {
      if (!isRecord(candidate)) continue;
      const { id, account, expiresAt, dsmUrl, dsm } = candidate;
      if (
        typeof id !== 'string' ||
        !SESSION_ID_RE.test(id) ||
        typeof account !== 'string' ||
        account.length === 0 ||
        typeof expiresAt !== 'number' ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= now ||
        typeof dsmUrl !== 'string' ||
        dsmUrl !== this.dsmUrl
      ) {
        continue;
      }
      const snapshot = parseSnapshot(dsm);
      if (!snapshot) continue;
      const client = this.restoreClient(
        this.restoredSettings(account),
        snapshot,
      );
      this.sessions.set(id, { client, account, expiresAt });
    }
  }

  private scheduleSave(): void {
    if (!this.storeFile) return;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistNow();
    }, this.saveDebounceMs);
    this.saveTimer.unref();
  }

  private persistNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const file = this.storeFile;
    if (!file) return;

    const now = this.now();
    const records: PersistedSessionRecord[] = [];
    const dsmUrl = this.dsmUrl;
    if (dsmUrl) {
      for (const [id, session] of this.sessions) {
        if (session.expiresAt <= now) continue;
        const dsm = session.client.exportSession();
        if (!dsm) continue;
        records.push({
          id,
          account: session.account,
          expiresAt: session.expiresAt,
          dsmUrl,
          dsm,
        });
      }
    }

    const payload: PersistedSessionFile = {
      version: SESSION_STORE_VERSION,
      sessions: records,
    };
    const temp = `${file}.${process.pid}.${crypto
      .randomBytes(6)
      .toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      fs.chmodSync(temp, 0o600);
      fs.renameSync(temp, file);
    } catch (error) {
      console.error(
        '[sessions] could not persist user sessions:',
        error instanceof Error ? error.message : error,
      );
      try {
        fs.unlinkSync(temp);
      } catch {
        // Best-effort cleanup of the temporary file.
      }
    }
  }

  private cleanup(): void {
    const now = this.now();
    let changed = false;
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.sessions.delete(id);
        changed = true;
      }
    }
    if (changed) this.scheduleSave();
  }
}

export const userSessions = new UserSessionStore();
