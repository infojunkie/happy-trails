import https from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const WEB_PLAYER_API = 'SYNO.AudioStation.WebPlayer';
const WEB_PLAYER_ID = '__SYNO_WEB_PLAYER__';
const WEB_PLAYER_MAX_SONGS = 8192;
const AUTH_ERROR_CODES = new Set([105, 106, 107, 119]);
const LOGIN_REJECTED_CODES = new Set([400, 401, 402, 403, 404]);

export function audioStationUrl(dsmUrl: string): string {
  return `${dsmUrl.replace(/\/+$/, '')}/?launchApp=SYNO.SDS.AudioStation.Application`;
}

export interface DsmSettings {
  url: string;
  user: string;
  pass: string;
  timeoutMs: number;
  rejectUnauthorized: boolean;
}

export interface CoverImage {
  body: Buffer;
  contentType: string;
}

/** A regular file returned by a FileStation folder listing. */
export interface FileEntry {
  name: string;
  isdir: boolean;
}

/** One AudioStation playlist as returned by the Playlist API. */
export interface DsmPlaylist {
  id: string;
  name: string;
  library: 'personal' | 'shared';
  type: 'normal' | 'smart';
  sharing_status?: string;
  path?: string;
}

/** One song returned by `Playlist getinfo` with the song additions. */
export interface DsmPlaylistSong {
  id: string;
  path: string;
  title: string;
  additional?: {
    song_tag?: {
      album?: string;
      album_artist?: string;
      artist?: string;
      composer?: string;
      disc?: number;
      genre?: string;
      track?: number;
      year?: number;
      comment?: string;
    };
    song_audio?: {
      duration?: number;
      bitrate?: number;
      frequency?: number;
      codec?: string;
      container?: string;
      channel?: number;
      filesize?: number;
    };
  };
}

export interface DsmPlaylistTracks {
  playlist: DsmPlaylist;
  songs: DsmPlaylistSong[];
  total: number;
}

/** One AudioStation Pin as returned by `SYNO.AudioStation.Pin list`. */
export interface DsmPin {
  id: string;
  name: string;
  type: string;
  criteria: Record<string, unknown>;
}

/** A FileStation download, streamed so large PDFs are not buffered in memory. */
export interface FileStream {
  stream: Readable;
  status: number;
  headers: IncomingHttpHeaders;
}

export interface FileStreamOptions {
  /** Value for the upstream Accept header. */
  accept?: string;
  /** Accepted upstream content types (lowercase, without parameters). */
  contentTypes?: readonly string[];
}

/** An Audio Station audio stream, with the upstream status and headers. */
export interface AudioStream {
  stream: Readable;
  status: number;
  headers: IncomingHttpHeaders;
}

/**
 * Browsers disagree about the canonical MIME type for some containers. The
 * upstream type is forwarded by the stream proxy, so normalise the aliases
 * that matter to `<audio>` codec selection.
 */
const AUDIO_CONTENT_TYPE_ALIASES: Record<string, string> = {
  'audio/x-flac': 'audio/flac',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
};

const ALLOWED_COVER_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
]);

export function normalizeAudioContentType(
  value: string | string[] | undefined,
): string {
  const raw = Array.isArray(value) ? value[0] : value;
  const type = (raw ?? '').toLowerCase().split(';', 1)[0]?.trim();
  if (!type) return 'application/octet-stream';
  return AUDIO_CONTENT_TYPE_ALIASES[type] ?? type;
}

/** Allow-list safe bitmap cover formats; reject SVG and other active types. */
export function normalizeCoverContentType(
  value: string | string[] | undefined,
): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const type = (raw ?? '').toLowerCase().split(';', 1)[0]?.trim();
  return type && ALLOWED_COVER_CONTENT_TYPES.has(type) ? type : null;
}

export class DsmError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly sessionRejected = false,
  ) {
    super(message);
    this.name = 'DsmError';
  }
}

/**
 * Whether a DSM error means Synology rejected the session or credentials and
 * it could not be renewed. Transient transport errors return false.
 */
export function isDsmSessionRejected(error: unknown): boolean {
  return (
    error instanceof DsmError &&
    (error.sessionRejected ||
      (error.code !== undefined && AUTH_ERROR_CODES.has(error.code)))
  );
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof DsmError &&
    error.code !== undefined &&
    AUTH_ERROR_CODES.has(error.code)
  );
}

interface Session {
  token: string;
  cookie: string;
  account: string;
  /** DSM session id, used as an authentication fallback for stream URLs. */
  sid?: string;
}

/** Token-only DSM session metadata; never includes the user's password. */
export interface DsmSessionSnapshot {
  token: string;
  cookie: string;
  account: string;
  sid?: string;
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

type CoverResult =
  | { kind: 'image'; image: CoverImage }
  | { kind: 'missing' }
  | { kind: 'auth' }
  | { kind: 'error'; message: string };

type FileInfoResult =
  | { kind: 'exists' }
  | { kind: 'missing' }
  | { kind: 'auth' }
  | { kind: 'error'; message: string };

type FileListResult =
  | { kind: 'list'; files: FileEntry[] }
  | { kind: 'missing' }
  | { kind: 'auth' }
  | { kind: 'error'; message: string };

type FileStreamResult =
  | { kind: 'file'; file: FileStream }
  | { kind: 'missing' }
  | { kind: 'auth' }
  | { kind: 'error'; message: string };

type AudioStreamResult =
  | { kind: 'stream'; audio: AudioStream }
  | { kind: 'missing' }
  | { kind: 'auth' }
  | { kind: 'error'; message: string };

interface LoginPayload {
  success?: unknown;
  data?: { synotoken?: unknown; account?: unknown; sid?: unknown };
  error?: { code?: unknown };
}

interface ErrorPayload {
  success?: unknown;
  error?: { code?: unknown };
}

interface WebPlayerPayload extends ErrorPayload {
  data?: { songs?: unknown };
}

interface FileInfoEntry {
  code?: unknown;
  isdir?: unknown;
}

interface FileInfoPayload extends ErrorPayload {
  data?: { files?: unknown };
}

interface FileListEntry {
  name?: unknown;
  isdir?: unknown;
}

interface FileListPayload extends ErrorPayload {
  data?: { files?: unknown; total?: unknown };
}

interface PlaylistListPayload extends ErrorPayload {
  data?: { playlists?: unknown };
}

interface PinListPayload extends ErrorPayload {
  data?: { items?: unknown; total?: unknown };
}

const PLAYLIST_ADDITIONS =
  'songs_song_tag,songs_song_audio,songs_song_rating,sharing_info';

function jsonBody(buffer: Buffer): unknown {
  try {
    return JSON.parse(buffer.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

/** Read at most `limit` bytes of an error response; discard the rest. */
function readSmallResponse(
  response: IncomingMessage,
  limit = 64 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;

    response.on('data', (chunk: Buffer) => {
      if (size >= limit) return;
      const remaining = limit - size;
      chunks.push(chunk.subarray(0, remaining));
      size += Math.min(chunk.length, remaining);
    });
    response.on('end', () => resolve(Buffer.concat(chunks)));
    response.on('error', reject);
  });
}

function errorCode(payload: unknown): number | undefined {
  const code = (payload as ErrorPayload | null)?.error?.code;
  return typeof code === 'number' ? code : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function playlistFromPayload(value: unknown): DsmPlaylist | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const id = optionalString(record.id);
  const name = optionalString(record.name);
  if (!id || !name) return null;
  const sharingStatus = optionalString(record.sharing_status);
  const path = optionalString(record.path);
  // The id prefix is authoritative; `library` is not always present.
  const library = id.startsWith('playlist_personal_')
    ? 'personal'
    : id.startsWith('playlist_shared_')
      ? 'shared'
      : record.library === 'personal'
        ? 'personal'
        : 'shared';
  const type = id.includes('_smart/')
    ? 'smart'
    : record.type === 'smart'
      ? 'smart'
      : 'normal';
  return {
    id,
    name,
    library,
    type,
    ...(sharingStatus === undefined ? {} : { sharing_status: sharingStatus }),
    ...(path === undefined ? {} : { path }),
  };
}

function pinFromPayload(value: unknown): DsmPin | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const id = optionalString(record.id);
  const type = optionalString(record.type);
  const name = optionalString(record.name) ?? '';
  if (!id || !type) return null;
  const criteria =
    typeof record.criteria === 'object' &&
    record.criteria !== null &&
    !Array.isArray(record.criteria)
      ? (record.criteria as Record<string, unknown>)
      : {};
  return { id, name, type, criteria };
}

function playlistSongFromPayload(value: unknown): DsmPlaylistSong | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const id = optionalString(record.id);
  const path = optionalString(record.path);
  const title = optionalString(record.title);
  if (!id || !path || !title) return null;
  const additional =
    typeof record.additional === 'object' && record.additional !== null
      ? (record.additional as Record<string, unknown>)
      : {};
  const tag =
    typeof additional.song_tag === 'object' && additional.song_tag !== null
      ? (additional.song_tag as Record<string, unknown>)
      : {};
  const audio =
    typeof additional.song_audio === 'object' &&
    additional.song_audio !== null
      ? (additional.song_audio as Record<string, unknown>)
      : {};
  return {
    id,
    path,
    title,
    additional: {
      song_tag: {
        album: optionalString(tag.album),
        album_artist: optionalString(tag.album_artist),
        artist: optionalString(tag.artist),
        composer: optionalString(tag.composer),
        disc: optionalNumber(tag.disc),
        genre: optionalString(tag.genre),
        track: optionalNumber(tag.track),
        year: optionalNumber(tag.year),
        comment: optionalString(tag.comment),
      },
      song_audio: {
        duration: optionalNumber(audio.duration),
        bitrate: optionalNumber(audio.bitrate),
        frequency: optionalNumber(audio.frequency),
        codec: optionalString(audio.codec),
        container: optionalString(audio.container),
        channel: optionalNumber(audio.channel),
        filesize: optionalNumber(audio.filesize),
      },
    },
  };
}

/**
 * Minimal Synology DSM client for AudioStation covers.
 *
 * Login is lazy and shared between concurrent requests. Synology decides
 * whether credentials and tokens are accepted; there is no local backoff.
 */
export class DsmClient {
  private session: Session | null = null;
  private loginPromise: Promise<Session> | null = null;
  private readonly agent: https.Agent;

  constructor(
    private readonly settings: DsmSettings,
    restoredSession?: DsmSessionSnapshot,
  ) {
    this.agent = new https.Agent({
      keepAlive: true,
      rejectUnauthorized: settings.rejectUnauthorized,
    });
    if (restoredSession) {
      this.session = { ...restoredSession };
    }
  }

  /** Serializable token/cookie metadata for a token-only restored session. */
  exportSession(): DsmSessionSnapshot | null {
    if (!this.session) return null;
    return {
      token: this.session.token,
      cookie: this.session.cookie,
      account: this.session.account,
      ...(this.session.sid ? { sid: this.session.sid } : {}),
    };
  }

  async getCover(trackId: number): Promise<CoverImage | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const result = await this.requestCover(session, trackId);

      if (result.kind === 'image') return result.image;
      if (result.kind === 'missing') return null;

      // Expired/invalid sessions are retried once with a fresh login.
      this.session = null;
      if (attempt === 1) {
        if (result.kind === 'error') throw new DsmError(result.message);
        return null;
      }
    }
    return null;
  }

  /**
   * Whether an exact file path exists in the shared-folder namespace used by
   * FileStation (for example `/music/Artist/Album/Artwork.pdf`).
   */
  async fileExists(path: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const result = await this.requestFileInfo(session, path);

      if (result.kind === 'exists') return true;
      if (result.kind === 'missing') return false;

      this.session = null;
      if (attempt === 1) {
        if (result.kind === 'error') throw new DsmError(result.message);
        return false;
      }
    }
    return false;
  }

  /**
   * List regular files in a FileStation folder. Returns an empty array when
   * the folder does not exist. Album folders are small, but the request is
   * paged so an unexpectedly large folder is still listed completely.
   */
  async listFiles(folderPath: string): Promise<FileEntry[]> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const result = await this.requestFileList(session, folderPath);

      if (result.kind === 'list') return result.files;
      if (result.kind === 'missing') return [];

      this.session = null;
      if (attempt === 1) {
        if (result.kind === 'error') throw new DsmError(result.message);
        return [];
      }
    }
    return [];
  }

  /** All playlists visible to this session (shared plus personal). */
  async listPlaylists(): Promise<DsmPlaylist[]> {
    const data = await this.playlistData('list', {
      library: 'all',
      offset: '0',
      limit: '1000',
    });
    if (!Array.isArray(data.playlists)) return [];
    return data.playlists
      .map((entry) => playlistFromPayload(entry))
      .filter((entry): entry is DsmPlaylist => entry !== null);
  }

  /**
   * One playlist page. The Playlist API returns songs only when the matching
   * `songs_*` additions are requested.
   */
  async getPlaylist(
    id: string,
    library: 'personal' | 'shared',
    offset: number,
    limit: number,
  ): Promise<DsmPlaylistTracks> {
    const data = await this.playlistData('getinfo', {
      id,
      library,
      offset: String(offset),
      limit: String(limit),
      additional: PLAYLIST_ADDITIONS,
    });
    const entry = Array.isArray(data.playlists) ? data.playlists[0] : undefined;
    if (!entry) throw new DsmError('Playlist not found');
    const playlist = playlistFromPayload(entry);
    if (!playlist) throw new DsmError('Playlist metadata is unavailable');
    const rawSongs = entry.additional?.songs;
    const songs = Array.isArray(rawSongs)
      ? rawSongs
          .map((song) => playlistSongFromPayload(song))
          .filter((song): song is DsmPlaylistSong => song !== null)
      : [];
    const total = Number(entry.additional?.songs_total);
    return {
      playlist,
      songs,
      total: Number.isSafeInteger(total) && total >= 0 ? total : songs.length,
    };
  }

  /** The signed-in user's AudioStation pins, in pin order. */
  async listPins(): Promise<DsmPin[]> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const url = this.endpoint('/webapi/entry.cgi');
      const body = new URLSearchParams({
        api: 'SYNO.AudioStation.Pin',
        version: '1',
        method: 'list',
        offset: '0',
        limit: '-1',
      }).toString();
      const response = await this.request(
        url,
        {
          Accept: 'application/json',
          'X-SYNO-TOKEN': session.token,
          'X-Requested-With': 'XMLHttpRequest',
          ...(session.cookie ? { Cookie: session.cookie } : {}),
        },
        { method: 'POST', body },
      );
      const payload = jsonBody(response.body) as PinListPayload | null;
      const code = errorCode(payload);
      const authFailure =
        response.status === 401 ||
        response.status === 403 ||
        (code !== undefined && AUTH_ERROR_CODES.has(code));
      if (authFailure) {
        this.session = null;
        if (attempt === 0) continue;
        throw new DsmError('DSM session rejected', code);
      }
      if (response.status < 200 || response.status >= 300) {
        throw new DsmError(
          `AudioStation pin request returned HTTP ${response.status}`,
        );
      }
      if (payload?.success !== true) {
        throw new DsmError(
          `AudioStation pin request failed${code === undefined ? '' : ` (code ${code})`}`,
          code,
        );
      }
      const items = Array.isArray(payload.data?.items)
        ? payload.data.items
        : [];
      return items
        .map((item) => pinFromPayload(item))
        .filter((item): item is DsmPin => item !== null);
    }
    throw new DsmError('AudioStation pin request failed');
  }

  private async playlistData(
    method: 'list' | 'getinfo',
    params: Record<string, string>,
  ): Promise<{ playlists?: unknown }> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const url = this.endpoint('/webapi/AudioStation/playlist.cgi');
      const body = new URLSearchParams({
        api: 'SYNO.AudioStation.Playlist',
        version: '3',
        method,
        ...params,
      }).toString();
      const response = await this.request(
        url,
        {
          Accept: 'application/json',
          'X-SYNO-TOKEN': session.token,
          'X-Requested-With': 'XMLHttpRequest',
          ...(session.cookie ? { Cookie: session.cookie } : {}),
        },
        { method: 'POST', body },
      );
      const payload = jsonBody(response.body) as PlaylistListPayload | null;
      const code = errorCode(payload);
      const authFailure =
        response.status === 401 ||
        response.status === 403 ||
        (code !== undefined && AUTH_ERROR_CODES.has(code));
      if (authFailure) {
        this.session = null;
        if (attempt === 0) continue;
        throw new DsmError('DSM session rejected', code);
      }
      if (response.status < 200 || response.status >= 300) {
        throw new DsmError(
          `AudioStation playlist request returned HTTP ${response.status}`,
        );
      }
      if (payload?.success !== true) {
        throw new DsmError(
          `AudioStation playlist request failed${code === undefined ? '' : ` (code ${code})`}`,
          code,
        );
      }
      return payload.data ?? {};
    }
    throw new DsmError('AudioStation playlist request failed');
  }

  /**
   * Open a FileStation download as a stream. Returns null when the file is not
   * found. `range` is forwarded so the browser can seek inside large PDFs.
   */
  async openFile(
    path: string,
    range?: string,
    options: FileStreamOptions = {},
  ): Promise<FileStream | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const result = await this.requestFileStream(
        session,
        path,
        range,
        options,
      );

      if (result.kind === 'file') return result.file;
      if (result.kind === 'missing') return null;

      this.session = null;
      if (attempt === 1) {
        if (result.kind === 'error') throw new DsmError(result.message);
        return null;
      }
    }
    return null;
  }

  /**
   * Open a track's audio stream from Audio Station. The returned stream is
   * piped directly to the browser; `range` and `ifRange` are forwarded so the
   * browser can seek. Returns null when the track has no playable file.
   */
  async openAudioStream(
    trackId: number,
    options: {
      range?: string;
      ifRange?: string;
      method?: 'GET' | 'HEAD';
    } = {},
  ): Promise<AudioStream | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await this.ensureSession();
      const result = await this.requestAudioStream(session, trackId, options);

      if (result.kind === 'stream') return result.audio;
      if (result.kind === 'missing') return null;
      if (result.kind === 'error') throw new DsmError(result.message);

      // Expired/invalid sessions are retried once with a fresh login.
      this.session = null;
      if (attempt === 1) {
        throw new DsmError(
          'Audio Station rejected the stream request',
          105,
        );
      }
    }
    return null;
  }

  /**
   * Replace the Audio Station web-player queue with these songs and start it.
   * The browser's Audio Station window picks up this shared queue when opened.
   * `updateplaylist` needs the token in an X-SYNO-TOKEN header (not the query).
   */
  async updateWebPlayer(trackIds: number[]): Promise<void> {
    if (trackIds.length === 0) {
      throw new DsmError('No playable tracks found for this album');
    }
    if (trackIds.length > WEB_PLAYER_MAX_SONGS) {
      throw new DsmError(
        `Album has too many tracks for Audio Station (${trackIds.length} > ${WEB_PLAYER_MAX_SONGS})`,
      );
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const session = await this.ensureSession();
        const queueLength = await this.webPlayerQueueLength(session);
        await this.updateWebPlayerQueue(session, trackIds, queueLength);
        return;
      } catch (error) {
        this.session = null;
        if (attempt === 1 || !isAuthError(error)) throw error;
      }
    }
  }

  private ensureSession(): Promise<Session> {
    if (this.session) return Promise.resolve(this.session);

    if (!this.loginPromise) {
      this.loginPromise = this.login()
        .then((session) => {
          this.session = session;
          return session;
        })
        .finally(() => {
          this.loginPromise = null;
        });
    }
    return this.loginPromise;
  }

  private async login(): Promise<Session> {
    if (!this.settings.user || !this.settings.pass) {
      throw new DsmError(
        'DSM credentials are unavailable for this restored session',
        undefined,
        true,
      );
    }
    const url = this.endpoint('/webapi/entry.cgi');
    url.searchParams.set('api', 'SYNO.API.Auth');
    url.searchParams.set('version', '7');
    url.searchParams.set('method', 'login');
    url.searchParams.set('account', this.settings.user);
    url.searchParams.set('passwd', this.settings.pass);
    url.searchParams.set('enable_syno_token', 'yes');

    const response = await this.request(url, { Accept: 'application/json' });
    if (response.status < 200 || response.status >= 300) {
      throw new DsmError(`DSM login returned HTTP ${response.status}`);
    }

    const payload = jsonBody(response.body) as LoginPayload | null;
    const token = payload?.data?.synotoken;
    if (payload?.success !== true || typeof token !== 'string' || !token) {
      const code = errorCode(payload);
      throw new DsmError(
        `DSM login failed${code === undefined ? '' : ` (code ${code})`}`,
        code,
        code !== undefined && LOGIN_REJECTED_CODES.has(code),
      );
    }

    const setCookies = response.headers['set-cookie'] ?? [];
    const cookie = setCookies
      .map((value) => value.split(';', 1)[0])
      .filter((value): value is string => Boolean(value))
      .join('; ');

    const account =
      typeof payload?.data?.account === 'string' && payload.data.account
        ? payload.data.account
        : this.settings.user;
    const sid = payload?.data?.sid;

    return {
      token,
      cookie,
      account,
      ...(typeof sid === 'string' && sid ? { sid } : {}),
    };
  }

  /** Verify credentials now (used by the interactive sign-in flow). */
  async connect(): Promise<string> {
    const session = await this.ensureSession();
    return session.account;
  }

  private async requestCover(
    session: Session,
    trackId: number,
  ): Promise<CoverResult> {
    const url = this.endpoint('/webapi/AudioStation/cover.cgi');
    url.searchParams.set('api', 'SYNO.AudioStation.Cover');
    // false means "return an error instead of Synology's generic artwork";
    // the UI then falls back to its generated placeholder.
    url.searchParams.set('output_default', 'false');
    url.searchParams.set('is_hr', 'false');
    url.searchParams.set('version', '3');
    url.searchParams.set('library', 'shared');
    url.searchParams.set('method', 'getsongcover');
    url.searchParams.set('view', 'large');
    url.searchParams.set('id', `music_${trackId}`);
    url.searchParams.set('SynoToken', session.token);

    const response = await this.request(url, {
      Accept: 'image/*',
      ...(session.cookie ? { Cookie: session.cookie } : {}),
    });

    const rawContentType = String(
      response.headers['content-type'] ?? '',
    ).toLowerCase();
    const contentType = normalizeCoverContentType(response.headers['content-type']);

    if (
      response.status >= 200 &&
      response.status < 300 &&
      contentType !== null
    ) {
      return {
        kind: 'image',
        image: {
          body: response.body,
          contentType,
        },
      };
    }

    if (response.status === 404) return { kind: 'missing' };
    if (response.status === 401 || response.status === 403) {
      return { kind: 'auth' };
    }

    // Synology often answers HTTP 200 with a JSON error body.
    const code = errorCode(jsonBody(response.body));
    if (code === 105 || code === 106 || code === 107 || code === 119) {
      return { kind: 'auth' };
    }
    if (code !== undefined) return { kind: 'missing' };

    return {
      kind: 'error',
      message: `unexpected cover response (HTTP ${response.status}, ${rawContentType || 'unknown type'})`,
    };
  }

  private async requestFileInfo(
    session: Session,
    path: string,
  ): Promise<FileInfoResult> {
    const url = this.endpoint('/webapi/entry.cgi');
    url.searchParams.set('api', 'SYNO.FileStation.List');
    url.searchParams.set('version', '2');
    url.searchParams.set('method', 'getinfo');
    url.searchParams.set('path', path);
    url.searchParams.set('additional', '["size","type"]');
    url.searchParams.set('SynoToken', session.token);

    const response = await this.request(url, {
      Accept: 'application/json',
      ...(session.cookie ? { Cookie: session.cookie } : {}),
    });

    if (response.status === 401 || response.status === 403) {
      return { kind: 'auth' };
    }
    if (response.status < 200 || response.status >= 300) {
      return {
        kind: 'error',
        message: `FileStation returned HTTP ${response.status}`,
      };
    }

    const payload = jsonBody(response.body) as FileInfoPayload | null;
    if (payload?.success !== true) {
      const code = errorCode(payload);
      if (code === 408) return { kind: 'missing' };
      if (code !== undefined && AUTH_ERROR_CODES.has(code)) {
        return { kind: 'auth' };
      }
      return {
        kind: 'error',
        message: `FileStation rejected the file query${code === undefined ? '' : ` (code ${code})`}`,
      };
    }

    const files = payload.data?.files;
    const entry = Array.isArray(files)
      ? (files[0] as FileInfoEntry | undefined)
      : undefined;
    if (!entry) return { kind: 'missing' };

    // getinfo reports a missing path inside a successful response.
    if (entry.code === 408) return { kind: 'missing' };
    if (entry.code !== undefined) {
      const code = typeof entry.code === 'number' ? entry.code : undefined;
      if (code !== undefined && AUTH_ERROR_CODES.has(code)) {
        return { kind: 'auth' };
      }
      return {
        kind: 'error',
        message: `FileStation could not inspect the file${code === undefined ? '' : ` (code ${code})`}`,
      };
    }
    return entry.isdir === false ? { kind: 'exists' } : { kind: 'missing' };
  }

  private async requestFileList(
    session: Session,
    folderPath: string,
  ): Promise<FileListResult> {
    const files: FileEntry[] = [];
    const pageSize = 1000;
    const maxPages = 10;
    let offset = 0;

    for (let page = 0; page < maxPages; page += 1) {
      const url = this.endpoint('/webapi/entry.cgi');
      url.searchParams.set('api', 'SYNO.FileStation.List');
      url.searchParams.set('version', '2');
      url.searchParams.set('method', 'list');
      url.searchParams.set('folder_path', folderPath);
      url.searchParams.set('filetype', 'file');
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('limit', String(pageSize));
      url.searchParams.set('SynoToken', session.token);

      const response = await this.request(url, {
        Accept: 'application/json',
        ...(session.cookie ? { Cookie: session.cookie } : {}),
      });

      if (response.status === 401 || response.status === 403) {
        return { kind: 'auth' };
      }
      if (response.status < 200 || response.status >= 300) {
        return {
          kind: 'error',
          message: `FileStation returned HTTP ${response.status}`,
        };
      }

      const payload = jsonBody(response.body) as FileListPayload | null;
      if (payload?.success !== true) {
        const code = errorCode(payload);
        if (code === 408) {
          return files.length > 0
            ? { kind: 'list', files }
            : { kind: 'missing' };
        }
        if (code !== undefined && AUTH_ERROR_CODES.has(code)) {
          return { kind: 'auth' };
        }
        return {
          kind: 'error',
          message: `FileStation rejected the folder listing${code === undefined ? '' : ` (code ${code})`}`,
        };
      }

      const rawFiles = payload.data?.files;
      const entries = Array.isArray(rawFiles) ? rawFiles : [];
      for (const raw of entries) {
        const entry = raw as FileListEntry;
        if (typeof entry.name !== 'string' || entry.name.length === 0) {
          continue;
        }
        files.push({ name: entry.name, isdir: entry.isdir === true });
      }

      offset += entries.length;
      const total =
        typeof payload.data?.total === 'number'
          ? payload.data.total
          : undefined;
      if (entries.length < pageSize) break;
      if (total !== undefined && offset >= total) break;
      if (entries.length === 0) break;
    }

    return { kind: 'list', files };
  }

  private async requestFileStream(
    session: Session,
    path: string,
    range: string | undefined,
    options: FileStreamOptions,
  ): Promise<FileStreamResult> {
    const url = this.endpoint('/webapi/entry.cgi');
    url.searchParams.set('api', 'SYNO.FileStation.Download');
    url.searchParams.set('version', '2');
    url.searchParams.set('method', 'download');
    url.searchParams.set('path', path);
    url.searchParams.set('mode', 'open');
    url.searchParams.set('SynoToken', session.token);

    const accept = options.accept ?? 'application/pdf';
    const contentTypes = options.contentTypes ?? ['application/pdf'];
    const response = await this.openResponse(url, {
      Accept: accept,
      ...(range ? { Range: range } : {}),
      ...(session.cookie ? { Cookie: session.cookie } : {}),
    });

    const status = response.statusCode ?? 0;
    const contentType =
      String(response.headers['content-type'] ?? '')
        .toLowerCase()
        .split(';', 1)[0] ?? '';

    if (
      (status === 200 || status === 206) &&
      contentTypes.includes(contentType)
    ) {
      return {
        kind: 'file',
        file: { stream: response, status, headers: response.headers },
      };
    }

    if (status === 401 || status === 403) {
      response.resume();
      return { kind: 'auth' };
    }
    if (status === 404) {
      response.resume();
      return { kind: 'missing' };
    }

    // Synology returns HTTP 200 with a JSON error body for some failures, and
    // an HTML error page (usually 502) when the path is not accessible.
    const body = await readSmallResponse(response);
    const code = errorCode(jsonBody(body));
    if (code === 408) return { kind: 'missing' };
    if (code !== undefined && AUTH_ERROR_CODES.has(code)) {
      return { kind: 'auth' };
    }
    if (contentType === 'text/html') return { kind: 'missing' };
    return {
      kind: 'error',
      message: `unexpected file response (HTTP ${status}, ${contentType || 'unknown type'})`,
    };
  }

  private async requestAudioStream(
    session: Session,
    trackId: number,
    options: {
      range?: string;
      ifRange?: string;
      method?: 'GET' | 'HEAD';
    },
  ): Promise<AudioStreamResult> {
    const url = this.endpoint('/webapi/AudioStation/stream.cgi');
    url.searchParams.set('api', 'SYNO.AudioStation.Stream');
    url.searchParams.set('version', '2');
    url.searchParams.set('method', 'stream');
    url.searchParams.set('id', `music_${trackId}`);
    url.searchParams.set('library', 'shared');
    url.searchParams.set('SynoToken', session.token);
    if (session.sid) url.searchParams.set('_sid', session.sid);

    const headers: Record<string, string> = {
      Accept: 'audio/*',
      'X-SYNO-TOKEN': session.token,
      ...(session.cookie ? { Cookie: session.cookie } : {}),
      ...(options.range ? { Range: options.range } : {}),
      ...(options.ifRange ? { 'If-Range': options.ifRange } : {}),
    };

    const response = await this.openResponse(
      url,
      headers,
      options.method ?? 'GET',
    );

    const status = response.statusCode ?? 0;
    const contentType =
      String(response.headers['content-type'] ?? '')
        .toLowerCase()
        .split(';', 1)[0] ?? '';

    if (
      (status === 200 || status === 206) &&
      (contentType.startsWith('audio/') ||
        contentType === 'application/octet-stream')
    ) {
      return {
        kind: 'stream',
        audio: { stream: response, status, headers: response.headers },
      };
    }

    // A range beyond the end of the file has no audio body to forward.
    if (status === 416) {
      response.resume();
      return {
        kind: 'stream',
        audio: { stream: response, status, headers: response.headers },
      };
    }

    if (status === 401 || status === 403) {
      response.resume();
      return { kind: 'auth' };
    }
    if (status === 404) {
      response.resume();
      return { kind: 'missing' };
    }

    // Synology answers some failures with HTTP 200 and a small JSON body.
    const body = await readSmallResponse(response);
    const code = errorCode(jsonBody(body));
    if (code === 408 || code === 404) return { kind: 'missing' };
    if (code !== undefined && AUTH_ERROR_CODES.has(code)) {
      return { kind: 'auth' };
    }
    return {
      kind: 'error',
      message: `unexpected audio response (HTTP ${status}, ${contentType || 'unknown type'})`,
    };
  }

  private openResponse(
    url: URL,
    headers: Record<string, string>,
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const request = https.request(
        url,
        {
          method,
          agent: this.agent,
          headers,
          timeout: this.settings.timeoutMs,
        },
        (response) => resolve(response),
      );

      request.on('timeout', () => {
        request.destroy(new Error('DSM request timed out'));
      });
      request.on('error', reject);
      request.end();
    });
  }

  private async webPlayerQueueLength(session: Session): Promise<number> {
    const url = this.endpoint('/webapi/AudioStation/web_player.cgi');
    url.searchParams.set('api', WEB_PLAYER_API);
    url.searchParams.set('version', '1');
    url.searchParams.set('method', 'getplaylist');
    url.searchParams.set('id', WEB_PLAYER_ID);
    url.searchParams.set('library', 'shared');
    url.searchParams.set('offset', '0');
    url.searchParams.set('limit', String(WEB_PLAYER_MAX_SONGS));
    url.searchParams.set('SynoToken', session.token);

    const response = await this.request(url, {
      Accept: 'application/json',
      ...(session.cookie ? { Cookie: session.cookie } : {}),
    });
    const payload = jsonBody(response.body) as WebPlayerPayload | null;
    if (payload?.success !== true) {
      const code = errorCode(payload);
      throw new DsmError(
        `Could not read the Audio Station queue${code === undefined ? '' : ` (code ${code})`}`,
        code,
      );
    }
    return Array.isArray(payload.data?.songs) ? payload.data.songs.length : 0;
  }

  private async updateWebPlayerQueue(
    session: Session,
    trackIds: number[],
    queueLength: number,
  ): Promise<void> {
    const url = this.endpoint('/webapi/AudioStation/web_player.cgi');
    const body = new URLSearchParams({
      api: WEB_PLAYER_API,
      version: '1',
      method: 'updateplaylist',
      id: WEB_PLAYER_ID,
      library: 'shared',
      offset: '0',
      limit: String(Math.min(queueLength, WEB_PLAYER_MAX_SONGS)),
      play: 'true',
      keep_shuffle_order: 'false',
      songs: trackIds.map((id) => `music_${id}`).join(','),
    }).toString();

    const response = await this.request(
      url,
      {
        Accept: 'application/json',
        'X-SYNO-TOKEN': session.token,
        'X-Requested-With': 'XMLHttpRequest',
        Referer: audioStationUrl(this.settings.url),
        ...(session.cookie ? { Cookie: session.cookie } : {}),
      },
      { method: 'POST', body },
    );

    if (response.status < 200 || response.status >= 300) {
      throw new DsmError(`Audio Station returned HTTP ${response.status}`);
    }

    const payload = jsonBody(response.body) as WebPlayerPayload | null;
    if (payload?.success !== true) {
      const code = errorCode(payload);
      throw new DsmError(
        `Audio Station rejected the playback request${code === undefined ? '' : ` (code ${code})`}`,
        code,
      );
    }
  }

  private endpoint(pathname: string): URL {
    return new URL(`${this.settings.url.replace(/\/+$/, '')}${pathname}`);
  }

  private request(
    url: URL,
    headers: Record<string, string>,
    options: { method?: 'GET' | 'POST'; body?: string } = {},
  ): Promise<RawResponse> {
    const body = options.body;
    const requestHeaders = body
      ? { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' }
      : headers;

    return new Promise((resolve, reject) => {
      const request = https.request(
        url,
        {
          method: options.method ?? 'GET',
          agent: this.agent,
          headers: requestHeaders,
          timeout: this.settings.timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;

          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              request.destroy(new Error('DSM response exceeded the size limit'));
              return;
            }
            chunks.push(chunk);
          });

          response.on('end', () => {
            resolve({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks),
            });
          });
          response.on('error', reject);
        },
      );

      request.on('timeout', () => {
        request.destroy(new Error('DSM request timed out'));
      });
      request.on('error', reject);
      request.end(body);
    });
  }
}
