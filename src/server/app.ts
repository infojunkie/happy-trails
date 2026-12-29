import express, {
  type ErrorRequestHandler,
  type Request,
  type Response,
} from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isSortKey,
  isSortOrder,
  MAX_RANDOM_SEED,
  type AlbumSummary,
  type AlbumsResponse,
  type ArtistsResponse,
  type GenresResponse,
  type PlaylistsResponse,
  type PlaylistSummary,
  type SearchFallback,
  type SessionResponse,
  type StatusResponse,
  type TrackSearchResponse,
  type TracksResponse,
} from '../shared/types.js';
import { about } from './about.js';
import { artwork, isPdfRelativePath } from './artwork.js';
import { filterPinsByQueryResult, pins, resolvePinnedPlaylists } from './pins.js';
import { playlists } from './playlists.js';
import { isPlayableAudioExtension } from './audio.js';
import { parseArtists, parseComposers } from './artists.js';
import {
  createTrackMatcherForAst,
  createTrackTermsMatcher,
  splitTrackTags,
} from './trackSearch.js';
import { positiveSearchTerms, queryPlan } from './searchPlan.js';
import { config } from './config.js';
import { covers } from './covers.js';
import { loadTracks } from './db.js';
import {
  DsmError,
  isDsmSessionRejected,
  normalizeAudioContentType,
  normalizeCoverContentType,
} from './dsm.js';
import { LIBRARY_UNAVAILABLE_ERROR, library } from './library.js';
import {
  albumSourceKey,
  albumSourceLabel,
  decodeAlbumKey,
  parentFolderPath,
} from './search.js';
import { playback } from './playback.js';
import {
  canonicalSearchUrl,
  renderShareHtml,
  type ShareImage,
  type ShareMeta,
} from './shareMeta.js';
import { userSessions } from './userSessions.js';
import {
  decodePlaylistKey,
  encodePlaylistKey,
  isPlaylistId,
} from '../shared/urlKeys.js';

const MAX_SEARCH_LENGTH = 200;
const MAX_OFFSET = 1_000_000;
/** Homepage/default description comes from package.json via /api/about. */
const siteDescription =
  about.description.trim() ||
  'Browse the music library by album, filtered by genre.';
/** Track audio is immutable and private to one browser session. */
const STREAM_CACHE_CONTROL = 'private, max-age=3600';
const FORWARDED_AUDIO_HEADERS = [
  'content-length',
  'content-range',
  'accept-ranges',
  'last-modified',
  'etag',
] as const;
/** Restrictive CSP with inline styles allowed for Leaflet and error pages. */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const HSTS_MAX_AGE = 'max-age=31536000';

/**
 * Inline Content-Disposition for a user-supplied PDF filename. The quoted
 * fallback is ASCII-only; the RFC 5987 form preserves Unicode names.
 */
function inlinePdfDisposition(filename: string): string {
  const fallback = filename
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function artworkFolderProbe(folderPath: string): string | null {
  const normalized = folderPath
    .trim()
    .replaceAll('\\', '/')
    .replace(/\/+$/, '');
  if (!normalized.startsWith('/')) return null;
  return `${normalized}/__album__`;
}

/**
 * Pick the file path passed to ArtworkService. For a box-set root folder that
 * differs from the representative track's folder, pass a path inside the root
 * so albumFolderPathFor() resolves to the common parent folder.
 */
function artworkTargetPath(
  folderPath: string | null,
  coverPath: string,
): string {
  if (folderPath && folderPath !== parentFolderPath(coverPath)) {
    const probe = artworkFolderProbe(folderPath);
    if (probe) return probe;
  }
  return coverPath;
}

interface ImageFileStream {
  stream: NodeJS.ReadableStream & { destroy: () => void };
  status: number;
  headers: Record<string, string | string[] | undefined>;
}

function sendImageFile(
  res: import('express').Response,
  file: ImageFileStream,
): boolean {
  const contentType = normalizeCoverContentType(file.headers['content-type']);
  if (!contentType) {
    file.stream.destroy();
    return false;
  }
  res.status(file.status);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const passthroughHeaders = [
    'content-length',
    'content-range',
    'accept-ranges',
    'last-modified',
    'etag',
  ] as const;
  for (const name of passthroughHeaders) {
    const value = file.headers[name];
    if (typeof value === 'string') res.setHeader(name, value);
  }
  file.stream.on('error', (error) => {
    console.error('[cover] image stream failed:', error);
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  });
  res.on('close', () => file.stream.destroy());
  file.stream.pipe(res);
  return true;
}

function discKeyFromRequest(req: import('express').Request): string | null {
  const raw = req.query.disc;
  if (raw === undefined) return null;
  if (typeof raw !== 'string') return '';
  const key = raw.trim();
  return key.length > 0 && key.length <= 1024 ? key : '';
}


const currentDir = path.dirname(fileURLToPath(import.meta.url));
/** Works both for src/server/*.ts (tsx) and dist/server/*.js (built). */
const publicDir = path.resolve(currentDir, '../../public');

export interface AppDependencies {
  library: Pick<
    typeof library,
    | 'status'
    | 'genres'
    | 'regions'
    | 'series'
    | 'queryAlbums'
    | 'queryTracks'
    | 'queryArtists'
    | 'queryAlbumTracks'
    | 'albumForKey'
    | 'albumMatchesQuery'
    | 'coverPathFor'
    | 'albumFolderFor'
    | 'discCoverPathFor'
    | 'serieKeysFor'
  >;
  loadTracks: typeof loadTracks;
  covers: Pick<typeof covers, 'getCover'>;
  artwork: Pick<
    typeof artwork,
    | 'listArtworks'
    | 'openArtwork'
    | 'openOriginalCover'
    | 'originalCoverFile'
    | 'coverFilesEqual'
  >;
  userSessions: Pick<
    typeof userSessions,
    | 'enabled'
    | 'cookieName'
    | 'get'
    | 'login'
    | 'destroy'
    | 'cookieOptions'
    | 'clearCookieOptions'
  >;
  playlists: Pick<typeof playlists, 'enabled' | 'list' | 'tracks'>;
  pins: Pick<typeof pins, 'list' | 'items'>;
  playback: Pick<
    typeof playback,
    | 'enabled'
    | 'audioStationUrlFor'
    | 'playAlbum'
    | 'playTrack'
    | 'openStream'
  >;
  config: Pick<
    typeof config,
    | 'defaultPageSize'
    | 'maxPageSize'
    | 'dsmUrl'
    | 'dsmFrontendAllowedOrigins'
    | 'publicBaseUrl'
    | 'trustProxy'
  >;
}

const defaultDependencies: AppDependencies = {
  library,
  loadTracks,
  covers,
  artwork,
  userSessions,
  playlists,
  pins,
  playback,
  config,
};

/** Host header values are plain host[:port]; reject anything else early. */
function normalizeHost(value: string | null | undefined): string | null {
  const host = (value ?? '').trim().toLowerCase();
  if (!host || !/^[a-z0-9._\-[\]:]+$/.test(host)) return null;
  return host.endsWith('.') ? host.slice(0, -1) : host;
}

/**
 * The origin used for a ":port" DSM_FRONTEND_URL. It comes from the Host the
 * browser used (or X-Forwarded-Host when a reverse proxy rewrites Host), and
 * must exactly match a configured DSM_FRONTEND_ALLOWED_ORIGINS entry. Origin
 * and Referer are deliberately ignored: they are attacker-controlled on a
 * cross-site navigation. The matched entry supplies the scheme.
 */
function requestOrigin(
  req: Request,
  allowedOrigins: readonly string[],
): string | null {
  const candidates = [
    normalizeHost(req.get('host')),
    normalizeHost(req.get('x-forwarded-host')?.split(',')[0]),
  ];

  for (const host of candidates) {
    if (!host) continue;
    for (const allowed of allowedOrigins) {
      try {
        const url = new URL(allowed);
        const candidate = new URL(`${url.protocol}//${host}`);
        // URL normalises case, default ports, and IPv6 brackets.
        if (candidate.host === url.host) return url.origin;
      } catch {
        // Ignore malformed headers; the allowlist itself is validated above.
      }
    }
  }
  return null;
}

function requestHosts(req: Request): string[] {
  const hosts = new Set<string>();
  const host = normalizeHost(req.get('host'));
  if (host) hosts.add(host);
  const forwarded = normalizeHost(req.get('x-forwarded-host')?.split(',')[0]);
  if (forwarded) hosts.add(forwarded);
  return [...hosts];
}

function isSameOriginValue(value: string, hosts: readonly string[]): boolean {
  if (value === 'null') return false;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return hosts.includes(url.host.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * State-changing playback GETs are only allowed from the app itself. Modern
 * browsers send Sec-Fetch-Site; Origin/Referer are checked when present.
 * Direct navigations (bookmarks) without those headers stay allowed.
 */
function isCrossSitePlaybackRequest(req: Request): boolean {
  const fetchSite = req.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return true;
  }
  const hosts = requestHosts(req);
  const origin = req.get('origin');
  if (origin !== undefined && !isSameOriginValue(origin, hosts)) return true;
  const referer = req.get('referer');
  if (referer !== undefined && !isSameOriginValue(referer, hosts)) return true;
  return false;
}

function stringParam(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.find((item): item is string => typeof item === 'string');
  }
  return undefined;
}

function integerParam(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = stringParam(value);
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/** `refresh=1` bypasses the short-lived AudioStation list/page caches. */
function refreshRequested(value: unknown): boolean {
  return stringParam(value) === '1';
}

function unavailable(res: Response, dependencies: AppDependencies): void {
  const status = dependencies.library.status();
  res.status(503).json({
    error: status.error
      ? LIBRARY_UNAVAILABLE_ERROR
      : 'The library index is still being built',
  });
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

function loginErrorMessage(error: unknown): {
  status: number;
  message: string;
} {
  if (error instanceof DsmError) {
    switch (error.code) {
      case 400:
        return { status: 401, message: 'Incorrect username or password.' };
      case 401:
        return { status: 401, message: 'This DSM account is disabled.' };
      case 402:
        return {
          status: 401,
          message: 'This DSM account is not allowed to sign in.',
        };
      case 403:
      case 404:
        return {
          status: 401,
          message:
            'This DSM account requires two-factor authentication, which is not supported here.',
        };
      default:
        return {
          status: 502,
          message: `Synology sign-in failed${error.code === undefined ? '' : ` (code ${error.code})`}.`,
        };
    }
  }
  return { status: 502, message: 'Could not reach Synology DSM.' };
}

/** Drop a server session after Synology rejects its token and renewal fails. */
function rejectDsmSession(
  req: Request,
  res: Response,
  dependencies: AppDependencies,
): void {
  dependencies.userSessions.destroy(req);
  res.clearCookie(
    dependencies.userSessions.cookieName,
    dependencies.userSessions.clearCookieOptions(req),
  );
}

function withPageTitleBrand(title: string): string {
  if (title === 'Happy Trails' || title.endsWith(' — Happy Trails')) {
    return title;
  }
  return `${title} — Happy Trails`;
}

function playErrorPage(
  title: string,
  message: string,
  audioStation: string | null,
): string {
  const openLink = audioStation
    ? `<p><a class="button" href="${escapeHtml(audioStation)}">Open Audio Station</a></p>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(withPageTitleBrand(title))}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f4f0; color: #1d1c19; font-family: ui-sans-serif, system-ui, sans-serif; }
  main { max-width: 32rem; margin: 2rem; padding: 2rem; background: #fff; border: 1px solid #e0ded7; border-radius: 16px; }
  h1 { margin: 0 0 0.75rem; font-size: 1.25rem; }
  p { margin: 0.5rem 0 1rem; line-height: 1.5; color: #6f6b63; }
  a { color: #3b5bdb; }
  a.button { display: inline-block; padding: 0.6rem 1rem; border-radius: 999px; background: #3b5bdb; color: #fff; text-decoration: none; }
  @media (prefers-color-scheme: dark) { body { background: #121214; color: #f0efeb; } main { background: #1c1c20; border-color: #303036; } p { color: #a5a29a; } a { color: #8fa4ff; } a.button { background: #8fa4ff; color: #0d1020; } }
</style>
</head>
<body><main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
${openLink}
<p><a href="/">Back to the library</a></p>
</main></body></html>`;
}

function rejectCrossSitePlayback(res: Response): void {
  res
    .status(403)
    .type('html')
    .send(
      playErrorPage(
        'Playback request blocked',
        'Playback links can only be opened from Happy Trails.',
        null,
      ),
    );
}

/** Trail-ends page for malformed or missing entity URLs. */
function notFoundPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Page not found — Happy Trails</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f4f0; color: #1d1c19; font-family: ui-sans-serif, system-ui, sans-serif; padding: 2rem; }
  main { max-width: 36rem; text-align: center; }
  img { display: block; width: min(100%, 32rem); height: auto; margin: 0 auto; border-radius: 16px; border: 1px solid #e0ded7; box-shadow: 0 12px 32px rgba(28, 26, 20, 0.18); }
  h1 { margin: 1.5rem 0 0.5rem; font-size: 1.5rem; }
  p { margin: 0.5rem 0 1.5rem; line-height: 1.5; color: #6f6b63; }
  a.button { display: inline-block; padding: 0.6rem 1rem; border-radius: 999px; background: #3b5bdb; color: #fff; text-decoration: none; }
  @media (prefers-color-scheme: dark) { body { background: #121214; color: #f0efeb; } img { border-color: #303036; } p { color: #a5a29a; } a.button { background: #8fa4ff; color: #0d1020; } }
</style>
</head>
<body><main>
<img src="/trail-ends.webp" alt="A weathered wooden sign reading TRAIL ENDS on a rocky desert trail" width="640" height="425" />
<h1>Page not found</h1>
<p>This trail doesn't go anywhere. The album or playlist may have moved.</p>
<a class="button" href="/">Back to the library</a>
</main></body></html>`;
}

/** Race a promise against a short timeout; the losing promise is observed. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

let indexHtml: string | null = null;

/** Read the SPA shell once; every share route injects its own metadata. */
function readIndexHtml(): string {
  indexHtml ??= fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  return indexHtml;
}

function defaultShareImage(origin: string): ShareImage {
  return {
    url: `${origin}/share-default.png`,
    alt: 'Happy Trails',
    width: 1200,
    height: 630,
  };
}

/** Short card description for an album; comments are deliberately excluded. */
function albumShareDescription(album: AlbumSummary): string {
  const parts = [`Album by ${album.artist}`];
  if (album.year !== null) parts.push(String(album.year));
  parts.push(
    album.trackCount === 1 ? '1 track' : `${album.trackCount} tracks`,
  );
  if (album.genres.length > 0) {
    parts.push(album.genres.slice(0, 3).join(', '));
  }
  return parts.join(' · ');
}

/** Build the Express app with injectable services (used by the API tests). */
export function createApp(
  dependencies: AppDependencies = defaultDependencies,
): express.Express {
  const app = express();
  app.disable('x-powered-by');
  if (dependencies.config.trustProxy !== false) {
    // Needed so req.secure is correct for cookie flags behind a trusted
    // reverse proxy. Never enable this on a directly exposed port without
    // restricting it to the proxy address/CIDR.
    app.set('trust proxy', dependencies.config.trustProxy);
  }

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    if (req.secure) {
      res.setHeader('Strict-Transport-Security', HSTS_MAX_AGE);
    }
    next();
  });

  app.use(express.json({ limit: '16kb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.get('/api/status', (req, res) => {
    const session = dependencies.userSessions.get(req);
    const status = dependencies.library.status();
    const body: StatusResponse = {
      ...status,
      error: status.error ? LIBRARY_UNAVAILABLE_ERROR : null,
      authenticated: session !== null,
      account: session?.account ?? null,
    };
    res.json(body);
  });

  app.get('/api/about', (_req, res) => {
    res.json(about);
  });

  app.get('/api/session', (req, res) => {
    const session = dependencies.userSessions.get(req);
    const body: SessionResponse = {
      authenticated: session !== null,
      account: session?.account ?? null,
    };
    res.json(body);
  });

  app.post('/api/session/login', async (req, res) => {
    if (!dependencies.userSessions.enabled || !dependencies.config.dsmUrl) {
      res.status(503).json({ error: 'Synology sign-in is not configured.' });
      return;
    }

    const body: unknown = req.body;
    const record =
      body !== null && typeof body === 'object'
        ? (body as Record<string, unknown>)
        : {};
    const username =
      typeof record.username === 'string' ? record.username.trim() : '';
    const password = typeof record.password === 'string' ? record.password : '';

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    if (username.length > 256 || password.length > 1024) {
      res.status(400).json({ error: 'Username or password is too long.' });
      return;
    }

    try {
      const { sessionId, account } = await dependencies.userSessions.login(username, password);
      res.cookie(
        dependencies.userSessions.cookieName,
        sessionId,
        dependencies.userSessions.cookieOptions(req),
      );
      const result: SessionResponse = { authenticated: true, account };
      res.json(result);
    } catch (error) {
      const { status, message } = loginErrorMessage(error);
      console.error('[session] sign-in failed:', message);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/session/logout', (req, res) => {
    dependencies.userSessions.destroy(req);
    res.clearCookie(
      dependencies.userSessions.cookieName,
      dependencies.userSessions.clearCookieOptions(req),
    );
    const result: SessionResponse = { authenticated: false, account: null };
    res.json(result);
  });

  app.get('/api/playlists', async (req, res) => {
    const session = dependencies.userSessions.get(req);
    if (!session && !dependencies.playlists.enabled) {
      res.status(503).json({
        error: 'Playlists require a DSM service account or a signed-in user',
      });
      return;
    }
    try {
      const refresh = refreshRequested(req.query.refresh);
      const body = await dependencies.playlists.list(
        session?.client ?? null,
        session?.account ?? 'service',
        session !== null,
        refresh,
      );
      let pinned: PlaylistSummary[] = [];
      if (session) {
        try {
          const rawPins = await dependencies.pins.list(
            session.client,
            session.account,
            refresh,
          );
          pinned = resolvePinnedPlaylists(rawPins, [
            ...body.personal,
            ...body.shared,
          ]);
        } catch (pinError) {
          if (session && isDsmSessionRejected(pinError)) {
            rejectDsmSession(req, res, dependencies);
            res
              .status(401)
              .json({ error: 'Your Synology session expired. Sign in again.' });
            return;
          }
          // Playlists remain usable when the pin lookup fails.
          const message =
            pinError instanceof Error ? pinError.message : String(pinError);
          console.warn('[pins] could not list pinned playlists:', message);
        }
      }
      res.json({ ...body, pinned });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[playlists] could not list playlists:', message);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        res
          .status(401)
          .json({ error: 'Your Synology session expired. Sign in again.' });
        return;
      }
      res.status(502).json({ error: 'Could not load playlists.' });
    }
  });

  app.get('/api/playlists/:id/tracks', async (req, res) => {
    const id = req.params.id;
    if (!/^playlist_(personal|shared)_(normal|smart)\/.+/.test(id)) {
      res.status(400).json({ error: 'Invalid playlist id' });
      return;
    }
    const session = dependencies.userSessions.get(req);
    if (id.startsWith('playlist_personal_') && !session) {
      res.status(401).json({ error: 'Sign in to open a personal playlist' });
      return;
    }
    if (!session && !dependencies.playlists.enabled) {
      res.status(503).json({
        error: 'Playlists require a DSM service account or a signed-in user',
      });
      return;
    }
    const offset = integerParam(req.query.offset, 0, 0, MAX_OFFSET);
    const limit = integerParam(
      req.query.limit,
      dependencies.config.defaultPageSize,
      1,
      dependencies.config.maxPageSize,
    );
    try {
      const body = await dependencies.playlists.tracks(
        session?.client ?? null,
        session?.account ?? 'service',
        id,
        offset,
        limit,
        refreshRequested(req.query.refresh),
      );
      res.json(body);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[playlists] could not load playlist:', message);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        res
          .status(401)
          .json({ error: 'Your Synology session expired. Sign in again.' });
        return;
      }
      if (error instanceof DsmError && error.code === 412) {
        res.status(404).json({ error: 'Playlist not found' });
        return;
      }
      res.status(502).json({ error: 'Could not load this playlist.' });
    }
  });

  app.get('/api/pins', async (req, res) => {
    const session = dependencies.userSessions.get(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in to view pins' });
      return;
    }
    try {
      const body = await dependencies.pins.items(
        session.client,
        session.account,
        (key) => dependencies.library.albumForKey(key),
        refreshRequested(req.query.refresh),
      );
      const q = (stringParam(req.query.q) ?? '')
        .slice(0, MAX_SEARCH_LENGTH)
        .trim();
      const filtered = q
        ? filterPinsByQueryResult(body.pins, q, dependencies.library)
        : { pins: body.pins };
      res.json({
        total: filtered.pins.length,
        allTotal: body.allTotal ?? body.total,
        pins: filtered.pins,
        ...(filtered.fallback ? { fallback: filtered.fallback } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('[pins] could not list pins:', message);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        res
          .status(401)
          .json({ error: 'Your Synology session expired. Sign in again.' });
        return;
      }
      res.status(502).json({ error: 'Could not load pins.' });
    }
  });

  app.get('/api/genres', (_req, res) => {
    const status = dependencies.library.status();
    if (!status.ready) {
      unavailable(res, dependencies);
      return;
    }
    const body: GenresResponse = {
      totalAlbums: status.albumCount,
      genres: dependencies.library.genres(),
      regions: dependencies.library.regions(),
      series: dependencies.library.series(),
      libraryVersion: status.libraryVersion,
    };
    res.json(body);
  });

  app.get('/api/albums', (req, res) => {
    if (!dependencies.library.status().ready) {
      unavailable(res, dependencies);
      return;
    }

    const q = (stringParam(req.query.q) ?? '').slice(0, MAX_SEARCH_LENGTH).trim();
    const sortParam = stringParam(req.query.sort);
    const sort = isSortKey(sortParam) ? sortParam : 'added';
    const orderParam = stringParam(req.query.order);
    const order = isSortOrder(orderParam) ? orderParam : 'desc';
    const seed = integerParam(req.query.seed, 0, 0, MAX_RANDOM_SEED);
    const offset = integerParam(req.query.offset, 0, 0, MAX_OFFSET);
    const limit = integerParam(
      req.query.limit,
      dependencies.config.defaultPageSize,
      1,
      dependencies.config.maxPageSize,
    );
    const result = dependencies.library.queryAlbums({
      q,
      sort,
      order,
      seed,
      offset,
      limit,
    });
    const body: AlbumsResponse = {
      total: result.total,
      offset,
      limit,
      albums: result.albums,
      libraryVersion: result.libraryVersion,
      ...(result.fallback ? { fallback: result.fallback } : {}),
    };
    res.json(body);
  });

  app.get('/api/artists', (req, res) => {
    if (!dependencies.library.status().ready) {
      unavailable(res, dependencies);
      return;
    }
    const q = (stringParam(req.query.q) ?? '')
      .slice(0, MAX_SEARCH_LENGTH)
      .trim();
    const offset = integerParam(req.query.offset, 0, 0, MAX_OFFSET);
    const limit = integerParam(
      req.query.limit,
      dependencies.config.defaultPageSize,
      1,
      dependencies.config.maxPageSize,
    );
    const result = dependencies.library.queryArtists({ q, offset, limit });
    const body: ArtistsResponse = {
      total: result.total,
      offset,
      limit,
      artists: result.artists,
      libraryVersion: result.libraryVersion,
      ...(result.fallback ? { fallback: result.fallback } : {}),
    };
    res.json(body);
  });

  app.get('/api/tracks', (req, res) => {
    if (!dependencies.library.status().ready) {
      unavailable(res, dependencies);
      return;
    }

    const q = (stringParam(req.query.q) ?? '').slice(0, MAX_SEARCH_LENGTH).trim();
    const sortParam = stringParam(req.query.sort);
    const sort = isSortKey(sortParam) ? sortParam : 'added';
    const orderParam = stringParam(req.query.order);
    const order = isSortOrder(orderParam) ? orderParam : 'desc';
    const seed = integerParam(req.query.seed, 0, 0, MAX_RANDOM_SEED);
    const offset = integerParam(req.query.offset, 0, 0, MAX_OFFSET);
    const limit = integerParam(
      req.query.limit,
      dependencies.config.defaultPageSize,
      1,
      dependencies.config.maxPageSize,
    );
    const result = dependencies.library.queryTracks({
      q,
      sort,
      order,
      seed,
      offset,
      limit,
    });
    const body: TrackSearchResponse = {
      total: result.total,
      offset,
      limit,
      tracks: result.tracks,
      libraryVersion: result.libraryVersion,
      ...(result.fallback ? { fallback: result.fallback } : {}),
    };
    res.json(body);
  });

  /**
   * Flat, track-level pages for Play all. In albums mode the query selects
   * albums and every track of each matching album is returned in album order.
   */
  app.get('/api/playback/tracks', (req, res) => {
    if (!dependencies.library.status().ready) {
      unavailable(res, dependencies);
      return;
    }

    const mode = stringParam(req.query.mode);
    if (mode !== 'albums' && mode !== 'tracks') {
      res.status(400).json({ error: 'mode must be "albums" or "tracks"' });
      return;
    }
    const q = (stringParam(req.query.q) ?? '').slice(0, MAX_SEARCH_LENGTH).trim();
    const sortParam = stringParam(req.query.sort);
    const sort = isSortKey(sortParam) ? sortParam : 'added';
    const orderParam = stringParam(req.query.order);
    const order = isSortOrder(orderParam) ? orderParam : 'desc';
    const seed = integerParam(req.query.seed, 0, 0, MAX_RANDOM_SEED);
    const offset = integerParam(req.query.offset, 0, 0, MAX_OFFSET);
    const limit = integerParam(
      req.query.limit,
      dependencies.config.defaultPageSize,
      1,
      dependencies.config.maxPageSize,
    );
    const request = { q, sort, order, seed, offset, limit };
    const result =
      mode === 'albums'
        ? dependencies.library.queryAlbumTracks(request)
        : dependencies.library.queryTracks(request);
    const body: TrackSearchResponse = {
      total: result.total,
      offset,
      limit,
      tracks: result.tracks,
      libraryVersion: result.libraryVersion,
      ...(result.fallback ? { fallback: result.fallback } : {}),
    };
    res.json(body);
  });

  app.get('/api/albums/:key', (req, res) => {
    if (!dependencies.library.status().ready) {
      unavailable(res, dependencies);
      return;
    }

    const album = dependencies.library.albumForKey(req.params.key);
    if (!album) {
      res.status(404).json({ error: 'Album not found' });
      return;
    }
    res.json(album);
  });

  app.get('/api/albums/:key/cover', async (req, res) => {
    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res.status(400).end();
      return;
    }

    const discKey = discKeyFromRequest(req);
    if (discKey === '') {
      res.status(400).end();
      return;
    }

    if (discKey) {
      const discCoverPath = dependencies.library.discCoverPathFor(
        decoded.album,
        decoded.artist,
        discKey,
      );
      if (!discCoverPath) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(404).end();
        return;
      }
      let discCoverFile: string | null = null;
      try {
        discCoverFile = await dependencies.artwork.originalCoverFile(
          discCoverPath,
        );
      } catch (error) {
        console.error('[cover] could not find disc cover:', error);
      }
      if (!discCoverFile) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(404).end();
        return;
      }

      // Hide a disc cover that is the same as the album cover. This keeps
      // box sets whose discs reuse the main artwork free of duplicate
      // thumbnails, while still showing genuinely distinct disc covers.
      const albumCoverPath = dependencies.library.coverPathFor(
        decoded.album,
        decoded.artist,
      );
      if (albumCoverPath) {
        const albumFolder =
          dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
          parentFolderPath(albumCoverPath);
        const trackFolder = parentFolderPath(albumCoverPath);
        let rootCoverFile: string | null = null;
        if (albumFolder && trackFolder && albumFolder !== trackFolder) {
          const probe = artworkFolderProbe(albumFolder);
          if (probe) {
            try {
              rootCoverFile =
                await dependencies.artwork.originalCoverFile(probe);
            } catch {
              rootCoverFile = null;
            }
          }
        }
        let sameAsMain = false;
        if (rootCoverFile) {
          sameAsMain = await dependencies.artwork.coverFilesEqual(
            rootCoverFile,
            discCoverFile,
          );
        } else {
          const representativeFolder = trackFolder;
          const discFolder = parentFolderPath(discCoverPath);
          if (
            representativeFolder &&
            discFolder &&
            representativeFolder.replaceAll('\\', '/').replace(/\/+$/, '') ===
              discFolder.replaceAll('\\', '/').replace(/\/+$/, '')
          ) {
            sameAsMain = true;
          } else {
            try {
              const representativeCoverFile =
                await dependencies.artwork.originalCoverFile(albumCoverPath);
              if (representativeCoverFile) {
                sameAsMain = await dependencies.artwork.coverFilesEqual(
                  representativeCoverFile,
                  discCoverFile,
                );
              }
            } catch {
              sameAsMain = false;
            }
          }
        }
        if (sameAsMain) {
          res.setHeader('Cache-Control', 'private, max-age=300');
          res.status(404).end();
          return;
        }
      }

      let discFile;
      try {
        discFile = await dependencies.artwork.openOriginalCover(discCoverPath);
      } catch (error) {
        console.error('[cover] could not open disc cover:', error);
        res.status(502).end();
        return;
      }
      if (!discFile) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(404).end();
        return;
      }
      if (!sendImageFile(res, discFile)) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(404).end();
      }
      return;
    }

    const coverPath = dependencies.library.coverPathFor(
      decoded.album,
      decoded.artist,
    );
    if (!coverPath) {
      res.status(404).end();
      return;
    }

    const folderPath =
      dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
      parentFolderPath(coverPath);
    if (folderPath && folderPath !== parentFolderPath(coverPath)) {
      const probe = artworkFolderProbe(folderPath);
      if (probe) {
        let rootFile = null;
        try {
          rootFile = await dependencies.artwork.openOriginalCover(probe);
        } catch (error) {
          console.error('[cover] could not open root cover:', error);
        }
        if (rootFile && sendImageFile(res, rootFile)) return;
      }
    }

    const image = await dependencies.covers.getCover(coverPath);
    if (!image) {
      // Let the browser retry a missing cover after a short while.
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.status(404).end();
      return;
    }

    const contentType = normalizeCoverContentType(image.contentType);
    if (!contentType) {
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.status(404).end();
      return;
    }

    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type(contentType);
    res.send(image.body);
  });

  app.get('/api/albums/:key/cover/original', async (req, res) => {
    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res.status(400).end();
      return;
    }

    const discKey = discKeyFromRequest(req);
    if (discKey === '') {
      res.status(400).end();
      return;
    }

    const range =
      typeof req.headers.range === 'string' ? req.headers.range : undefined;
    let targets: string[] = [];
    if (discKey) {
      const discCoverPath = dependencies.library.discCoverPathFor(
        decoded.album,
        decoded.artist,
        discKey,
      );
      if (!discCoverPath) {
        res.status(404).end();
        return;
      }
      targets = [discCoverPath];
    } else {
      const coverPath = dependencies.library.coverPathFor(
        decoded.album,
        decoded.artist,
      );
      if (!coverPath) {
        res.status(404).end();
        return;
      }
      const folderPath =
        dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
        parentFolderPath(coverPath);
      if (folderPath && folderPath !== parentFolderPath(coverPath)) {
        const probe = artworkFolderProbe(folderPath);
        if (probe) targets.push(probe);
      }
      targets.push(coverPath);
    }

    let file = null;
    let hadError = false;
    for (const target of targets) {
      try {
        file = await dependencies.artwork.openOriginalCover(target, range);
      } catch (error) {
        hadError = true;
        console.error('[cover] could not open original cover:', error);
        continue;
      }
      if (file) break;
    }

    if (!file) {
      if (hadError && targets.length === 1) {
        res.status(502).end();
        return;
      }
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.status(404).end();
      return;
    }

    if (!sendImageFile(res, file)) {
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.status(404).end();
    }
  });

  app.get('/api/albums/:key/artworks', async (req, res) => {
    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res.status(400).end();
      return;
    }

    const coverPath = dependencies.library.coverPathFor(
      decoded.album,
      decoded.artist,
    );

    // The dialog fetches this list every time it opens; cache it briefly.
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (!coverPath) {
      res.json({ pdfs: [] });
      return;
    }

    const folderPath =
      dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
      parentFolderPath(coverPath);
    const target = artworkTargetPath(folderPath, coverPath);
    try {
      const pdfs = await dependencies.artwork.listArtworks(target);
      res.json({ pdfs });
    } catch {
      res.status(502).end();
    }
  });

  app.get('/api/albums/:key/artworks/:filename', async (req, res) => {
    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res.status(400).end();
      return;
    }

    const filename = req.params.filename;
    if (!filename || !isPdfRelativePath(filename)) {
      res.status(400).end();
      return;
    }

    const coverPath = dependencies.library.coverPathFor(
      decoded.album,
      decoded.artist,
    );
    if (!coverPath) {
      res.status(404).end();
      return;
    }

    const folderPath =
      dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
      parentFolderPath(coverPath);
    const target = artworkTargetPath(folderPath, coverPath);
    const range =
      typeof req.headers.range === 'string' ? req.headers.range : undefined;
    let file;
    try {
      file = await dependencies.artwork.openArtwork(
        target,
        filename,
        range,
      );
    } catch (error) {
      console.error('[artwork] could not open PDF:', error);
      res.status(502).end();
      return;
    }

    if (!file) {
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.status(404).end();
      return;
    }

    res.status(file.status);
    res.setHeader('Content-Type', 'application/pdf');
    const displayName = filename.slice(filename.lastIndexOf('/') + 1);
    res.setHeader('Content-Disposition', inlinePdfDisposition(displayName));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const passthroughHeaders = [
      'content-length',
      'content-range',
      'accept-ranges',
      'last-modified',
      'etag',
    ] as const;
    for (const name of passthroughHeaders) {
      const value = file.headers[name];
      if (typeof value === 'string') res.setHeader(name, value);
    }

    file.stream.on('error', (error) => {
      console.error('[artwork] PDF stream failed:', error);
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    res.on('close', () => file.stream.destroy());
    file.stream.pipe(res);
  });

  app.get('/api/albums/:key/tracks', async (req, res) => {
    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res.status(400).json({ error: 'Invalid album key' });
      return;
    }

    const query = (stringParam(req.query.q) ?? '')
      .slice(0, MAX_SEARCH_LENGTH)
      .trim();
    const rows = await dependencies.loadTracks(decoded.album, decoded.artist);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Album not found' });
      return;
    }
    const serieKeys = dependencies.library.serieKeysFor(
      decoded.album,
      decoded.artist,
    );
    const plan = queryPlan(query);
    let activeAst = plan.exactAst;
    const exactMatcher = createTrackMatcherForAst(
      decoded.album,
      plan.exactAst,
      serieKeys,
    );
    let matches = rows.map((row) => exactMatcher(row));
    let fallback: SearchFallback | undefined;
    if (query && !matches.some(Boolean) && plan.fallbackAst) {
      activeAst = plan.fallbackAst;
      const fallbackMatcher = createTrackMatcherForAst(
        decoded.album,
        plan.fallbackAst,
        serieKeys,
      );
      matches = rows.map((row) => fallbackMatcher(row));
      fallback = 'all-words';
    }
    if (query && !matches.some(Boolean)) {
      // No single track satisfies the whole query. Fall back to tracks that
      // contributed at least one positive term to the album-level match.
      const terms = positiveSearchTerms(activeAst);
      if (terms.length > 0) {
        const contributorMatcher = createTrackTermsMatcher(
          decoded.album,
          terms,
          serieKeys,
        );
        matches = rows.map((row) => contributorMatcher(row));
      }
    }

    const albumCoverPath = dependencies.library.coverPathFor(
      decoded.album,
      decoded.artist,
    );
    const albumFolder =
      dependencies.library.albumFolderFor(decoded.album, decoded.artist) ??
      (albumCoverPath ? parentFolderPath(albumCoverPath) : null);
    const normalizeFolder = (value: string | null): string | null => {
      if (!value) return null;
      const normalized = value.trim().replaceAll('\\', '/').replace(/\/+$/, '');
      return normalized.length > 0 ? normalized : null;
    };
    const normalizedAlbumFolder = normalizeFolder(albumFolder);
    const pathDuplicateCache = new Map<string, boolean>();
    const discCoverKeyFor = (sourceAlbum: string | null): string | null => {
      const sourceKey = albumSourceKey(sourceAlbum ?? '(Unknown Album)');
      let duplicate = pathDuplicateCache.get(sourceKey);
      if (duplicate === undefined) {
        const sourcePath = dependencies.library.discCoverPathFor(
          decoded.album,
          decoded.artist,
          sourceKey,
        );
        const sourceFolder = normalizeFolder(
          sourcePath ? parentFolderPath(sourcePath) : null,
        );
        duplicate =
          normalizedAlbumFolder !== null &&
          sourceFolder === normalizedAlbumFolder;
        pathDuplicateCache.set(sourceKey, duplicate);
      }
      return duplicate ? null : sourceKey;
    };

    const body: TracksResponse = {
      album: decoded.album,
      artist: decoded.artist,
      tracks: rows.map((row, index) => {
        const tags = splitTrackTags(row.genre);
        return {
          id: row.id,
          title: row.title,
          artist: row.artist,
          artists: parseArtists(row.artist),
          albumArtist: row.album_artist,
          composer: row.composer,
          composers: parseComposers(row.composer),
          matches: matches[index] ?? false,
          discCoverKey: discCoverKeyFor(row.source_album),
          genre: row.genre,
          genres: [...new Set(tags.genres)],
          regions: [...new Set(tags.regions)],
          year: row.year,
          track: row.track,
          disc: row.disc,
          sourceLabel: albumSourceLabel(row.source_album, decoded.album),
          duration: row.duration,
          bitrate: row.bitrate,
          frequency: row.frequency,
          playable: isPlayableAudioExtension(row.format),
        };
      }),
      ...(fallback ? { fallback } : {}),
    };
    res.json(body);
  });

  /**
   * Stream one track through happy-trails. The browser only ever sees this
   * same-origin URL; the DSM session cookie and SynoToken stay on the server.
   */
  const streamTrack = async (req: Request, res: Response): Promise<void> => {
    const rawId =
      typeof req.params.id === 'string' ? req.params.id : '';
    const musicId = /^\d+$/.test(rawId) ? Number(rawId) : Number.NaN;
    if (!Number.isSafeInteger(musicId) || musicId < 1) {
      res.status(400).json({ error: 'Invalid track id' });
      return;
    }

    const session = dependencies.userSessions.get(req);
    if (!session) {
      res.status(401).json({ error: 'Sign in to stream music.' });
      return;
    }

    const range =
      typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const ifRange =
      typeof req.headers['if-range'] === 'string'
        ? req.headers['if-range']
        : undefined;

    let audio;
    try {
      audio = await dependencies.playback.openStream(session.client, musicId, {
        range,
        ifRange,
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      });
    } catch (error) {
      console.error('[stream] could not open audio:', error);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        res.status(401).json({ error: 'Sign in to stream music.' });
        return;
      }
      res.status(502).json({ error: 'Could not stream this track.' });
      return;
    }

    if (!audio) {
      res.status(404).json({ error: 'Track not found' });
      return;
    }

    res.setHeader('Cache-Control', STREAM_CACHE_CONTROL);
    res.setHeader('X-Accel-Buffering', 'no');

    if (audio.status === 416) {
      const contentRange = audio.headers['content-range'];
      if (typeof contentRange === 'string') {
        res.setHeader('Content-Range', contentRange);
      }
      audio.stream.resume();
      res.status(416).end();
      return;
    }

    res.status(audio.status);
    res.setHeader(
      'Content-Type',
      normalizeAudioContentType(audio.headers['content-type']),
    );
    for (const name of FORWARDED_AUDIO_HEADERS) {
      const value = audio.headers[name];
      if (typeof value === 'string') res.setHeader(name, value);
    }

    if (req.method === 'HEAD') {
      audio.stream.resume();
      res.end();
      return;
    }

    audio.stream.on('error', (error) => {
      console.error('[stream] audio stream failed:', error);
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
    res.on('close', () => audio.stream.destroy());
    audio.stream.pipe(res);
  };

  app.get('/api/stream/:id', streamTrack);
  app.head('/api/stream/:id', streamTrack);

  app.get('/play/track/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isCrossSitePlaybackRequest(req)) {
      rejectCrossSitePlayback(res);
      return;
    }
    const audioStationEnabled = dependencies.playback.enabled;
    const frontendTarget = audioStationEnabled
      ? dependencies.playback.audioStationUrlFor(
          requestOrigin(req, dependencies.config.dsmFrontendAllowedOrigins),
        )
      : null;
    const rawId = req.params.id;
    const trackId = /^\d+$/.test(rawId) ? Number(rawId) : Number.NaN;

    if (!Number.isSafeInteger(trackId) || trackId < 1) {
      res
        .status(400)
        .type('html')
        .send(
          playErrorPage(
            'Invalid track link',
            'This playback link is not valid.',
            frontendTarget,
          ),
        );
      return;
    }

    if (!audioStationEnabled) {
      res
        .status(503)
        .type('html')
        .send(
          playErrorPage(
            'Playback unavailable',
            'Audio Station links are disabled.',
            null,
          ),
        );
      return;
    }

    const session = dependencies.userSessions.get(req);
    if (!session) {
      if (!frontendTarget) {
        res
          .status(503)
          .type('html')
          .send(
            playErrorPage(
              'Playback unavailable',
              'Synology DSM is not configured.',
              null,
            ),
          );
        return;
      }
      res.redirect(
        303,
        `/?login=1&playTrack=${encodeURIComponent(String(trackId))}`,
      );
      return;
    }

    if (!frontendTarget) {
      res
        .status(503)
        .type('html')
        .send(
          playErrorPage(
            'Playback unavailable',
            'The playback target could not be resolved.',
            null,
          ),
        );
      return;
    }

    try {
      await dependencies.playback.playTrack(session.client, trackId);
      res.redirect(303, frontendTarget);
    } catch (error) {
      console.error('[play] could not start track playback:', error);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        res.redirect(
          303,
          `/?login=1&playTrack=${encodeURIComponent(String(trackId))}`,
        );
        return;
      }
      res
        .status(502)
        .type('html')
        .send(
          playErrorPage(
            'Could not start playback',
            'Playback could not be started. Please try again.',
            frontendTarget,
          ),
        );
    }
  });

  app.get('/play/:key', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (isCrossSitePlaybackRequest(req)) {
      rejectCrossSitePlayback(res);
      return;
    }
    const audioStationEnabled = dependencies.playback.enabled;
    const frontendTarget = audioStationEnabled
      ? dependencies.playback.audioStationUrlFor(
          requestOrigin(req, dependencies.config.dsmFrontendAllowedOrigins),
        )
      : null;
    const playbackQuery = (stringParam(req.query.q) ?? '')
      .slice(0, MAX_SEARCH_LENGTH)
      .trim();

    const decoded = decodeAlbumKey(req.params.key);
    if (!decoded) {
      res
        .status(400)
        .type('html')
        .send(
          playErrorPage(
            'Invalid album link',
            'This playback link is not valid.',
            frontendTarget,
          ),
        );
      return;
    }

    if (!audioStationEnabled) {
      res
        .status(503)
        .type('html')
        .send(
          playErrorPage(
            'Playback unavailable',
            'Audio Station links are disabled.',
            null,
          ),
        );
      return;
    }

    const session = dependencies.userSessions.get(req);
    if (!session) {
      if (!frontendTarget) {
        res
          .status(503)
          .type('html')
          .send(
            playErrorPage(
              'Playback unavailable',
              'Synology DSM is not configured.',
              null,
            ),
          );
        return;
      }
      const loginParams = new URLSearchParams({
        login: '1',
        play: req.params.key,
      });
      if (playbackQuery) loginParams.set('playQuery', playbackQuery);
      res.redirect(303, `/?${loginParams.toString()}`);
      return;
    }

    if (!frontendTarget) {
      res
        .status(503)
        .type('html')
        .send(
          playErrorPage(
            'Playback unavailable',
            'The playback target could not be resolved.',
            null,
          ),
        );
      return;
    }

    try {
      await dependencies.playback.playAlbum(
        session.client,
        decoded.album,
        decoded.artist,
        playbackQuery || null,
      );
      res.redirect(303, frontendTarget);
    } catch (error) {
      console.error('[play] could not start playback:', error);
      if (session && isDsmSessionRejected(error)) {
        rejectDsmSession(req, res, dependencies);
        const loginParams = new URLSearchParams({
          login: '1',
          play: req.params.key,
        });
        if (playbackQuery) loginParams.set('playQuery', playbackQuery);
        res.redirect(303, `/?${loginParams.toString()}`);
        return;
      }
      res
        .status(502)
        .type('html')
        .send(
          playErrorPage(
            'Could not start playback',
            'Playback could not be started. Please try again.',
            frontendTarget,
          ),
        );
    }
  });

  // Share pages: the SPA shell with per-URL social-card metadata. Crawlers
  // read these tags from the initial HTML; the client restores the view.
  const sendSharePage = (res: Response, meta: ShareMeta): void => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(renderShareHtml(readIndexHtml(), meta));
  };

  const sendNotFound = (res: Response): void => {
    res.status(404).type('html').send(notFoundPage());
  };

  const shareOrigin = (req: Request): string => {
    if (dependencies.config.publicBaseUrl) {
      return dependencies.config.publicBaseUrl;
    }
    const host = normalizeHost(req.get('host')) ?? 'localhost';
    return `${req.protocol}://${host}`;
  };

  const PLAYLIST_META_TTL_MS = 5 * 60_000;
  const PLAYLIST_META_NEGATIVE_TTL_MS = 60_000;
  const PLAYLIST_META_TIMEOUT_MS = 2_000;
  const MAX_CACHED_PLAYLIST_META = 500;
  const playlistMetaCache = new Map<
    string,
    { playlist: PlaylistSummary | null; expiresAt: number }
  >();

  /** Coalesce concurrent crawler requests onto one AudioStation list call. */
  let sharedPlaylistsInFlight: Promise<PlaylistsResponse> | null = null;
  const loadSharedPlaylists = (): Promise<PlaylistsResponse> => {
    if (sharedPlaylistsInFlight === null) {
      sharedPlaylistsInFlight = withTimeout(
        dependencies.playlists.list(null, 'service', false),
        PLAYLIST_META_TIMEOUT_MS,
      ).finally(() => {
        sharedPlaylistsInFlight = null;
      });
    }
    return sharedPlaylistsInFlight;
  };

  const rememberPlaylistMeta = (
    id: string,
    playlist: PlaylistSummary | null,
    ttlMs: number,
  ): void => {
    if (playlistMetaCache.size >= MAX_CACHED_PLAYLIST_META) {
      const oldest = playlistMetaCache.keys().next().value;
      if (oldest !== undefined) playlistMetaCache.delete(oldest);
    }
    playlistMetaCache.set(id, {
      playlist,
      expiresAt: Date.now() + ttlMs,
    });
  };

  const resolveSharedPlaylist = async (
    id: string,
  ): Promise<PlaylistSummary | null> => {
    if (!dependencies.playlists.enabled) return null;
    const cached = playlistMetaCache.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached.playlist;
    try {
      const body = await loadSharedPlaylists();
      const playlist = body.shared.find((entry) => entry.id === id) ?? null;
      rememberPlaylistMeta(
        id,
        playlist,
        playlist ? PLAYLIST_META_TTL_MS : PLAYLIST_META_NEGATIVE_TTL_MS,
      );
      return playlist;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[share] could not resolve playlist metadata:', message);
      rememberPlaylistMeta(id, null, PLAYLIST_META_NEGATIVE_TTL_MS);
      return null;
    }
  };

  app.get('/', (req, res) => {
    // Legacy playlist links encode the entity in the query string. Send
    // crawlers and browsers to the canonical path so unfurls use its card.
    const legacyPlaylist =
      stringParam(req.query.view) === 'playlists'
        ? stringParam(req.query.playlist)?.trim()
        : undefined;
    if (legacyPlaylist && isPlaylistId(legacyPlaylist)) {
      res.redirect(301, `/playlist/${encodePlaylistKey(legacyPlaylist)}`);
      return;
    }

    const origin = shareOrigin(req);
    const query = (stringParam(req.query.q) ?? '')
      .trim()
      .slice(0, MAX_SEARCH_LENGTH);
    const pinsView = stringParam(req.query.view) === 'pins';
    const params = new URL(req.originalUrl, 'http://localhost').searchParams;
    sendSharePage(res, {
      title: pinsView
        ? 'Pins — Happy Trails'
        : query
          ? withPageTitleBrand(query)
          : 'Happy Trails',
      description: query
        ? 'Matching albums, tracks, and artists in the Happy Trails music library.'
        : siteDescription,
      canonicalUrl: canonicalSearchUrl(origin, params),
      type: 'website',
      image: defaultShareImage(origin),
    });
  });

  app.get('/index.html', (req, res) => {
    const origin = shareOrigin(req);
    sendSharePage(res, {
      title: 'Happy Trails',
      description: siteDescription,
      canonicalUrl: `${origin}/`,
      type: 'website',
      image: defaultShareImage(origin),
    });
  });

  app.get('/album/:key', (req, res) => {
    const key = req.params.key;
    if (!decodeAlbumKey(key)) {
      sendNotFound(res);
      return;
    }

    const origin = shareOrigin(req);
    const canonicalUrl = `${origin}/album/${encodeURIComponent(key)}`;

    // Until the index is ready, keep the link usable with generic metadata.
    if (!dependencies.library.status().ready) {
      sendSharePage(res, {
        title: 'Album — Happy Trails',
        description: siteDescription,
        canonicalUrl,
        type: 'website',
        image: defaultShareImage(origin),
      });
      return;
    }

    const album = dependencies.library.albumForKey(key);
    if (!album) {
      sendNotFound(res);
      return;
    }

    const coverPath = dependencies.library.coverPathFor(
      album.album,
      album.artist,
    );
    const hasCover = coverPath !== null && coverPath.length > 0;
    sendSharePage(res, {
      title: withPageTitleBrand(`${album.album} — ${album.artist}`),
      description: albumShareDescription(album),
      canonicalUrl,
      type: 'music.album',
      image: hasCover
        ? {
            url: `${origin}/api/albums/${encodeURIComponent(album.key)}/cover`,
            alt: `${album.album} cover`,
          }
        : defaultShareImage(origin),
    });
  });

  app.get('/playlist/:key', async (req, res) => {
    const key = req.params.key;
    const id = decodePlaylistKey(key);
    if (!id) {
      sendNotFound(res);
      return;
    }

    const origin = shareOrigin(req);
    const canonicalUrl = `${origin}/playlist/${encodeURIComponent(key)}`;

    // Personal playlists are not shareable. Only the signed-in owner can
    // load the page; crawlers and other visitors get the 404. The owner's
    // page still gets no OG/Twitter tags and no indexing.
    if (id.startsWith('playlist_personal_')) {
      if (!dependencies.userSessions.get(req)) {
        sendNotFound(res);
        return;
      }
      sendSharePage(res, {
        title: 'Playlist — Happy Trails',
        description: 'A playlist in the Happy Trails music library.',
        canonicalUrl,
        type: 'music.playlist',
        noindex: true,
        suppressSocial: true,
      });
      return;
    }

    const playlist = await resolveSharedPlaylist(id);
    if (!playlist) {
      sendSharePage(res, {
        title: 'Playlist — Happy Trails',
        description: 'A shared playlist in the Happy Trails music library.',
        canonicalUrl,
        type: 'music.playlist',
        image: defaultShareImage(origin),
      });
      return;
    }

    sendSharePage(res, {
      title: withPageTitleBrand(playlist.name),
      description: 'A shared playlist in the Happy Trails music library.',
      canonicalUrl,
      type: 'music.playlist',
      image: defaultShareImage(origin),
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(
    express.static(publicDir, {
      index: 'index.html',
      etag: true,
      maxAge: 0,
    }),
  );

  // Unknown paths get the trail-ends page. The JSON `/api` 404 is registered
  // above so API clients keep receiving JSON.
  app.use((_req, res) => {
    res.status(404).type('html').send(notFoundPage());
  });

  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    if (res.headersSent) return;
    const status =
      typeof error === 'object' && error !== null
        ? ((error as { status?: unknown; statusCode?: unknown }).status ??
          (error as { statusCode?: unknown }).statusCode)
        : undefined;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      res.status(status).json({
        error: status === 413 ? 'Request body is too large' : 'Bad request',
      });
      return;
    }
    console.error('[http] request failed:', error);
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(errorHandler);

  return app;
}

export const app = createApp();

export { publicDir };
