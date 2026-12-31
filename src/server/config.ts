import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SeriesAllowlistEntry } from './search.js';

// Load happy-trails/.env first, then the workspace-level .env one directory up
// (which holds DSADDR/DSUSER/DSPASSWD for the existing Synology scripts).
// dotenv never overrides values that are already present.
const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
for (const envPath of [
  path.join(projectRoot, '.env'),
  path.resolve(projectRoot, '..', '.env'),
]) {
  if (fs.existsSync(envPath)) dotenv.config({ path: envPath });
}

function integerFromEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

/** Keep the browser's stored search history small. */
const MAX_SEARCH_HISTORY_LIMIT = 200;

function booleanFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

/**
 * Parse TRUST_PROXY for Express's "trust proxy" setting.
 *
 * A boolean enables/disables it, a number is a hop count, and anything else
 * is passed to Express as a preset ("loopback") or comma-separated subnet
 * list. Enable this only when the app sits behind a trusted reverse proxy, so
 * X-Forwarded-Proto cannot be spoofed by direct clients.
 */
export function parseTrustProxy(
  rawValue: string | undefined,
): boolean | number | string {
  const raw = (rawValue ?? '').trim();
  if (!raw) return false;

  const lower = raw.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
  if (['0', 'false', 'no', 'off'].includes(lower)) return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

function identifierFromEnv(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`${name} must be a plain SQL identifier, got "${value}"`);
  }
  return value;
}

/**
 * Resolve INDEX_DB_DIR. A directory path (the default is
 * `$TMPDIR/happy-trails-index`) builds the SQLite index on disk; the special
 * value `:memory:` keeps it in the process heap. Returns null for `:memory:`.
 */
export function parseIndexDbDir(rawValue: string | undefined): string | null {
  const raw = (rawValue ?? '').trim();
  if (raw === ':memory:') return null;
  return path.resolve(raw || path.join(os.tmpdir(), 'happy-trails-index'));
}

/**
 * Resolve the optional persisted-session file. `:memory:` disables disk
 * sessions; otherwise an explicit path wins, falling back to
 * happy-trails-sessions.json beside the SQLite index (or no file when the
 * index itself is in memory).
 */
export function parseSessionStoreFile(
  rawValue: string | undefined,
  indexDbDir: string | null,
): string | null {
  const raw = (rawValue ?? '').trim();
  if (raw === ':memory:') return null;
  if (raw) return path.resolve(raw);
  if (indexDbDir === null) return null;
  return path.join(indexDbDir, 'happy-trails-sessions.json');
}

const DEFAULT_ARTIST_SEPARATOR_WORDS = [
  'feat.',
  'com',
  'part.',
  'avec',
  'with',
  'et',
  'e',
  'con',
  'vs.',
  'mit',
];

function artistSeparatorWords(): string[] {
  const raw = process.env.ARTIST_SEPARATOR_WORDS?.trim();
  const extra = raw
    ? raw
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];
  return [...DEFAULT_ARTIST_SEPARATOR_WORDS, ...extra];
}

function resolveConfigFilePath(rawValue: string | undefined): string | null {
  const raw = rawValue?.trim();
  if (!raw) return null;
  return path.isAbsolute(raw) ? raw : path.resolve(projectRoot, raw);
}

const warnedMissingConfigFiles = new Set<string>();

/** Read a config file path from the environment, or null when unset. */
function readConfigFile(
  rawValue: string | undefined,
  envName: string,
): string | null {
  const filePath = resolveConfigFilePath(rawValue);
  if (filePath === null) return null;

  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (!warnedMissingConfigFiles.has(filePath)) {
        warnedMissingConfigFiles.add(filePath);
        console.warn(
          `[config] ${envName} not found (${filePath}); ` +
            'using an empty list.',
        );
      }
      return null;
    }
    throw new Error(
      `Could not read ${envName} (${filePath}): ` +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
}

/**
 * Artist names whose punctuation must not be treated as a separator, one per
 * line in ARTIST_ALLOWLIST_FILE. The file is read verbatim, so a leading '#'
 * or any other punctuation is part of the name. Blank lines are ignored and
 * relative paths resolve from the project root.
 */
export function parseArtistAllowlistFile(
  rawValue: string | undefined,
): string[] {
  const contents = readConfigFile(rawValue, 'ARTIST_ALLOWLIST_FILE');
  if (contents === null) return [];
  return contents
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Raw album titles that must keep a literal " // " instead of treating the
 * suffix as a disc label, one per line in ALBUM_ALLOWLIST_FILE. Blank lines
 * are ignored; relative paths resolve from the project root.
 */
export function parseAlbumAllowlistFile(
  rawValue: string | undefined,
): string[] {
  const contents = readConfigFile(rawValue, 'ALBUM_ALLOWLIST_FILE');
  if (contents === null) return [];
  return contents
    .replace(/^\uFEFF/u, '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** Extra genre tags to classify as countries/regions; REGION_TAGS adds more. */
function regionTags(): string[] {
  const raw = process.env.REGION_TAGS?.trim();
  return raw
    ? raw
        .split('|')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];
}

/**
 * Series names that remove an album from all series when found anywhere in the
 * album title. Replaces SERIES_EXCEPTIONS; no defaults.
 */
function seriesDenylist(): string[] {
  const raw = process.env.SERIES_DENYLIST?.trim();
  return raw
    ? raw
        .split('|')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];
}

/**
 * Series names matched in album titles without `{...}`, one `Series
 * Name=title substring` entry per line in SERIES_ALLOWLIST_FILE. Entries
 * without "=" keep the old behaviour (name and match are the same). The split
 * is on the last "=" so a series name may contain "=". Blank lines are ignored
 * and relative paths resolve from the project root.
 */
export function parseSeriesAllowlistFile(
  rawValue: string | undefined,
): SeriesAllowlistEntry[] {
  const contents = readConfigFile(rawValue, 'SERIES_ALLOWLIST_FILE');
  if (contents === null) return [];

  const entries: SeriesAllowlistEntry[] = [];
  for (const line of contents.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    const entry = line.trim();
    if (!entry) continue;
    const separator = entry.lastIndexOf('=');
    const name = (separator >= 0 ? entry.slice(0, separator) : entry).trim();
    const match = (separator >= 0 ? entry.slice(separator + 1) : entry).trim();
    if (!match) continue;
    entries.push({
      name: (name || match).replace(/\s+/g, ' '),
      match,
    });
  }
  return entries;
}

/**
 * Parse a "|"-separated list of folder prefixes. Entries are trimmed and
 * trailing slashes are ignored; matching covers the whole subtree.
 */
export function parseFolderPrefixes(
  rawValue: string | undefined,
): string[] {
  const raw = (rawValue ?? '').trim();
  if (!raw) return [];
  return raw
    .split('|')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** A TRACKS_FOLDERS entry: a folder prefix and its track-level series name. */
export interface TrackFolder {
  series: string;
  prefix: string;
}

function folderBasename(folder: string): string {
  const trimmed = folder.replace(/\/+$/, '');
  const index = trimmed.lastIndexOf('/');
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/**
 * Parse `TRACKS_FOLDERS`: `|`-separated `Series Name=folder prefix` entries.
 * Entries without "=" use the folder's basename as the series name. The split
 * is on the last "="; trailing slashes are ignored.
 */
export function parseTracksFolders(
  rawValue: string | undefined,
): TrackFolder[] {
  const raw = (rawValue ?? '').trim();
  if (!raw) return [];
  const folders: TrackFolder[] = [];
  for (const rawEntry of raw.split('|')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const separator = entry.lastIndexOf('=');
    const name = (separator >= 0 ? entry.slice(0, separator) : '').trim();
    const folder = (separator >= 0 ? entry.slice(separator + 1) : entry).trim();
    const prefix = folder.replace(/\/+$/, '');
    if (!prefix) continue;
    const series = (name || folderBasename(prefix))
      .replace(/\s+/g, ' ')
      .trim();
    if (!series) continue;
    folders.push({ series, prefix });
  }
  return folders;
}

/** Track-level series name from the first matching TRACKS_FOLDERS prefix. */
export function trackSeriesForPath(
  filePath: string | null | undefined,
  folders: readonly TrackFolder[],
): string[] {
  if (!filePath) return [];
  for (const folder of folders) {
    if (filePath.startsWith(`${folder.prefix}/`)) return [folder.series];
  }
  return [];
}

/** Folder prefixes excluded from the index and every view. */
export function parseIgnoreFolders(
  rawValue: string | undefined,
): string[] {
  return parseFolderPrefixes(rawValue);
}

const dsmUrl = (process.env.DSM_URL ?? process.env.DSADDR ?? '').trim();

export interface DsmFrontendTarget {
  /** Fixed frontend URL, or null when the request origin is used. */
  url: string | null;
  /** Port to apply to an allow-listed request origin; null for a fixed URL. */
  originPort: number | null;
}

function fallbackTarget(fallback: string): DsmFrontendTarget {
  return {
    url: fallback.trim() || null,
    originPort: null,
  };
}

function parseOriginPort(raw: string): number | null {
  const match = /^:(\d+)$/.exec(raw);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return port;
}

/**
 * Parse DSM_FRONTEND_URL:
 * - empty: fall back to DSM_URL/DSADDR
 * - full http(s) URL: use verbatim
 * - ":<port>": keep the host the browser used and change only the port
 *
 * Path rewriting is deliberately not supported. The redirect host is never
 * derived from an arbitrary request header; it must match
 * DSM_FRONTEND_ALLOWED_ORIGINS.
 */
export function parseDsmFrontendUrl(
  rawValue: string | undefined,
  fallback: string,
): DsmFrontendTarget {
  const raw = (rawValue ?? '').trim();
  if (!raw) return fallbackTarget(fallback);

  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(
        `DSM_FRONTEND_URL must be an http(s) URL or ":port", got "${raw}"`,
      );
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(
        `DSM_FRONTEND_URL must be an http(s) URL or ":port", got "${raw}"`,
      );
    }
    return { url: raw, originPort: null };
  }

  const originPort = parseOriginPort(raw);
  if (originPort === null) {
    throw new Error(
      `DSM_FRONTEND_URL must be an http(s) URL or ":port", got "${raw}"`,
    );
  }
  return { url: null, originPort };
}

/**
 * Parse DSM_FRONTEND_ALLOWED_ORIGINS: comma-separated exact origins the app is
 * served from (for example "https://nas.example:8443,https://nas-local").
 * Only a request host that matches one of these origins can select a redirect
 * target, so an arbitrary Host/X-Forwarded-Host value cannot leave the list.
 */
export function parseAllowedFrontendOrigins(
  rawValue: string | undefined,
): string[] {
  const raw = (rawValue ?? '').trim();
  if (!raw) return [];

  const origins = new Set<string>();
  for (const entry of raw.split(',')) {
    const value = entry.trim();
    if (!value) continue;

    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(
        `DSM_FRONTEND_ALLOWED_ORIGINS entry must be an absolute origin, got "${value}"`,
      );
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(
        `DSM_FRONTEND_ALLOWED_ORIGINS entry must be an http(s) origin, got "${value}"`,
      );
    }
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== '/' && url.pathname !== '')
    ) {
      throw new Error(
        `DSM_FRONTEND_ALLOWED_ORIGINS entry must not include a path or credentials, got "${value}"`,
      );
    }
    origins.add(url.origin);
  }
  return [...origins];
}

/**
 * Parse PUBLIC_BASE_URL: the canonical origin used for social-card URLs.
 * Empty means the request origin is used instead. A configured value must be
 * an absolute http(s) origin with no path, query, hash, or credentials.
 */
export function parsePublicBaseUrl(
  rawValue: string | undefined,
): string | null {
  const raw = (rawValue ?? '').trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      `PUBLIC_BASE_URL must be an absolute http(s) origin, got "${raw}"`,
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`PUBLIC_BASE_URL must use http or https, got "${raw}"`);
  }
  if (url.username || url.password) {
    throw new Error('PUBLIC_BASE_URL must not include credentials');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error(
      `PUBLIC_BASE_URL must be an origin without a path, got "${raw}"`,
    );
  }
  return url.origin;
}

/** Apply a configured port to an HTTP(S) origin. */
export function formatOriginTarget(
  origin: string,
  originPort: number | null,
): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.pathname = '/';
    url.search = '';
    url.hash = '';
    if (originPort !== null) url.port = String(originPort);
    return url.toString();
  } catch {
    return null;
  }
}

/** Resolve a parsed frontend target for one request. */
export function resolveDsmFrontendBase(
  target: DsmFrontendTarget,
  origin: string | null,
): string | null {
  if (target.url !== null) return target.url;
  if (target.originPort === null || !origin) return null;
  return formatOriginTarget(origin, target.originPort);
}

const frontendTarget = parseDsmFrontendUrl(
  process.env.DSM_FRONTEND_URL,
  dsmUrl,
);
const dsmFrontendAllowedOrigins = parseAllowedFrontendOrigins(
  process.env.DSM_FRONTEND_ALLOWED_ORIGINS,
);
if (
  frontendTarget.url === null &&
  frontendTarget.originPort !== null &&
  dsmFrontendAllowedOrigins.length === 0
) {
  throw new Error(
    'DSM_FRONTEND_ALLOWED_ORIGINS is required when DSM_FRONTEND_URL is ":port"',
  );
}
const dsmUser = (process.env.DSM_USER ?? process.env.DSUSER ?? '').trim();
const dsmPass = process.env.DSM_PASS ?? process.env.DSPASSWD ?? '';
const dsmConfigured =
  dsmUrl.length > 0 && dsmUser.length > 0 && dsmPass.length > 0;
const dsmTimeoutMs = integerFromEnv('DSM_TIMEOUT_MS', 10_000, 1);
/** The NAS usually has a self-signed certificate. */
const dsmRejectUnauthorized = booleanFromEnv(
  'DSM_TLS_REJECT_UNAUTHORIZED',
  false,
);

export const config = {
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: integerFromEnv('PORT', 3000, 1),
  databaseUrl: process.env.DATABASE_URL?.trim() || undefined,
  /** Directory for the on-disk SQLite index; null uses `:memory:`. */
  indexDbDir: parseIndexDbDir(process.env.INDEX_DB_DIR),
  /** JSONL log written by index builds (main process and worker). */
  indexBuildLogFile: (() => {
    const custom = process.env.INDEX_BUILD_LOG_FILE?.trim();
    if (custom) return path.resolve(custom);
    const indexDir = parseIndexDbDir(process.env.INDEX_DB_DIR);
    return path.join(
      indexDir ?? os.tmpdir(),
      'happy-trails-index-build.log',
    );
  })(),
  /** Token-only persisted user sessions; null disables disk persistence. */
  sessionStoreFile: parseSessionStoreFile(
    process.env.SESSION_STORE_FILE,
    parseIndexDbDir(process.env.INDEX_DB_DIR),
  ),
  schema: identifierFromEnv('MUSIC_SCHEMA', 'public'),
  table: identifierFromEnv('MUSIC_TABLE', 'music'),
  trackTable: identifierFromEnv('TRACK_TABLE', 'track'),
  /** How often the music table is checked for changes. */
  checkIntervalMs: Math.max(
    10_000,
    integerFromEnv(
      'LIBRARY_CHECK_MS',
      integerFromEnv('LIBRARY_REFRESH_MS', 60_000, 1),
      1,
    ),
  ),
  statementTimeoutMs: integerFromEnv('DB_STATEMENT_TIMEOUT_MS', 30_000, 1),
  defaultPageSize: integerFromEnv('PAGE_SIZE', 48, 1),
  maxPageSize: integerFromEnv('MAX_PAGE_SIZE', 200, 1),
  /** How long each album stays visible in the full-screen Cover Flow. */
  coverflowIntervalMs: integerFromEnv('COVERFLOW_INTERVAL_MS', 6_000, 500),
  /**
   * Number of recent searches the browser keeps in localStorage. Set to 0 to
   * disable search history.
   */
  searchHistoryLimit: Math.min(
    integerFromEnv('SEARCH_HISTORY_LIMIT', 50, 0),
    MAX_SEARCH_HISTORY_LIMIT,
  ),
  /** Express "trust proxy" value; off unless the app is behind a proxy. */
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  /**
   * Canonical origin for social-card URLs. Unset falls back to the request
   * origin, which is fine locally but should be configured behind a proxy.
   */
  publicBaseUrl: parsePublicBaseUrl(process.env.PUBLIC_BASE_URL),
  /** Words that separate multiple artists; ARTIST_SEPARATOR_WORDS adds more. */
  artistSeparatorWords: artistSeparatorWords(),
  /** Names kept intact, one per line in ARTIST_ALLOWLIST_FILE. */
  artistAllowlist: parseArtistAllowlistFile(
    process.env.ARTIST_ALLOWLIST_FILE,
  ),
  /** Resolved artist allowlist path, watched for changes at runtime. */
  artistAllowlistPath: resolveConfigFilePath(
    process.env.ARTIST_ALLOWLIST_FILE,
  ),
  /** Album titles kept literal, one per line in ALBUM_ALLOWLIST_FILE. */
  albumAllowlist: parseAlbumAllowlistFile(process.env.ALBUM_ALLOWLIST_FILE),
  /** Resolved album allowlist path, watched for changes at runtime. */
  albumAllowlistPath: resolveConfigFilePath(
    process.env.ALBUM_ALLOWLIST_FILE,
  ),
  /** Additional genre tags to treat as countries/regions. */
  regionTags: regionTags(),
  /** Series names that remove an album from all series when matched. */
  seriesDenylist: seriesDenylist(),
  /** Additional series names matched anywhere in a title without {...}. */
  seriesAllowlist: parseSeriesAllowlistFile(
    process.env.SERIES_ALLOWLIST_FILE,
  ),
  /** Resolved series allowlist path, watched for changes at runtime. */
  seriesAllowlistPath: resolveConfigFilePath(
    process.env.SERIES_ALLOWLIST_FILE,
  ),
  /** Shared smart-playlist definitions. */
  smartPlaylistFile:
    process.env.SMART_PLAYLIST_FILE?.trim() || '/etc/mt-daapd.playlist',
  /**
   * Root AudioStation appdata folder containing
   * `<user_id>/playlists/smart.playlist`.
   */
  smartPlaylistFolder:
    process.env.SMART_PLAYLIST_FOLDER?.trim() ||
    '/volume1/@appdata/AudioStation',
  /**
   * Folders whose tracks keep their album metadata but do not create entries
   * in the Albums view. Each track also gets the folder's series name.
   */
  tracksFolders: parseTracksFolders(process.env.TRACKS_FOLDERS),
  /**
   * Folder prefixes whose files are not indexed at all: no albums, tracks,
   * facets, dialogs, or playback. Ignored rows are removed before loose-track
   * detection, so an ignore entry wins when both configs match.
   */
  ignoreFolders: parseIgnoreFolders(process.env.IGNORE_FOLDERS),
  /** Required for user sign-in and playback. */
  dsmUrl: dsmUrl.length > 0 ? dsmUrl : null,
  /**
   * Enable Audio Station handoff links (modifier-click, dialog/error links,
   * and the /play routes). Requires a resolved frontend target; OFF by
   * default. Set AUDIO_STATION_LINK_ENABLED=true to enable. The legacy
   * AUDIO_STATION_FALLBACK_ENABLED variable is still accepted when the new
   * variable is unset.
   */
  audioStationLinkEnabled:
    (frontendTarget.url !== null || frontendTarget.originPort !== null) &&
    (process.env.AUDIO_STATION_LINK_ENABLED !== undefined
      ? booleanFromEnv('AUDIO_STATION_LINK_ENABLED', false)
      : booleanFromEnv('AUDIO_STATION_FALLBACK_ENABLED', false)),
  /**
   * Keep the screen awake while the native player is playing or the animated
   * Cover Flow is full screen. Best-effort: the browser may deny or release
   * the lock, and it is only held while the page is visible. Set
   * SCREEN_WAKE_LOCK_ENABLED=false to disable.
   */
  screenWakeLockEnabled: booleanFromEnv('SCREEN_WAKE_LOCK_ENABLED', true),
  dsmFrontendUrl: frontendTarget.url,
  dsmFrontendPort: frontendTarget.originPort,
  /** Exact app origins allowed to select an origin-based redirect target. */
  dsmFrontendAllowedOrigins,
  dsmTimeoutMs,
  dsmRejectUnauthorized,
  /**
   * Optional service account used only for album covers. Users sign in with
   * their own DSM credentials for playback.
   */
  dsm: dsmConfigured
    ? {
        url: dsmUrl,
        user: dsmUser,
        pass: dsmPass,
        timeoutMs: dsmTimeoutMs,
        rejectUnauthorized: dsmRejectUnauthorized,
      }
    : null,
  coverCacheTtlMs: integerFromEnv('COVER_CACHE_TTL_MS', 24 * 60 * 60_000, 0),
  coverCacheEntries: integerFromEnv('COVER_CACHE_ENTRIES', 500, 0),
} as const;

/** Schema-qualified, quoted table names. All parts are validated identifiers. */
export const musicTable = `"${config.schema}"."${config.table}"`;
export const trackTable = `"${config.schema}"."${config.trackTable}"`;
