import fs from 'node:fs';
import path from 'node:path';
import type {
  PlaylistSummary,
  PlaylistTrack,
  PlaylistTracksResponse,
  PlaylistsResponse,
} from '../shared/types.js';
import { isPlayableAudioExtension } from './audio.js';
import { parseArtists, parseComposers } from './artists.js';
import { config } from './config.js';
import { loadMusicIdsForSharePaths } from './db.js';
import {
  DsmClient,
  DsmError,
  type DsmPlaylist,
  type DsmPlaylistSong,
  type DsmPlaylistTracks,
} from './dsm.js';
import { isRegionTag } from './regions.js';
import { albumKey, normalizeAlbumName } from './search.js';
import { splitTrackTags } from './trackSearch.js';

const LIST_TTL_MS = 60_000;
const PAGE_TTL_MS = 30_000;
const SMART_FILE_TTL_MS = 60_000;
const MAX_CACHED_LISTS = 64;
const MAX_CACHED_PAGES = 512;
/** AudioStation's internal all-shared-songs playlist must never surface. */
const HIDDEN_PLAYLIST_NAMES = new Set(['__SYNO_AUDIO_SHARED_SONGS__']);

function isHiddenPlaylist(
  playlist: Pick<DsmPlaylist, 'id' | 'name'>,
): boolean {
  return (
    HIDDEN_PLAYLIST_NAMES.has(playlist.name.trim()) ||
    playlist.id.includes('__SYNO_AUDIO_SHARED_SONGS__')
  );
}

/** The two playlist operations needed from a DSM client (real or fake). */
export interface PlaylistSource {
  listPlaylists(): Promise<DsmPlaylist[]>;
  getPlaylist(
    id: string,
    library: 'personal' | 'shared',
    offset: number,
    limit: number,
  ): Promise<DsmPlaylistTracks>;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

interface SmartPlaylistSnapshot {
  loadedAt: number;
  shared: Map<string, string>;
  /** Per-user query maps keyed by the AudioStation user-id folder name. */
  personal: Map<string, Map<string, string>>;
}

/** Translate one mt-daapd expression into our search syntax. */
export function translateDaapExpression(expression: string): string {
  const translated = expression
    .replace(/&&/g, ' AND ')
    .replace(/\|\|/g, ' OR ')
    .replace(
      /([A-Za-z_][A-Za-z0-9_]*)\s+(not\s+)?includes\s+"((?:\\"|[^"])*)"/gi,
      (_match, rawField: string, negated: string | undefined, value: string) => {
        const field = daapField(rawField);
        const queryValue = unescapeDaapValue(value);
        if (field === 'path') {
          const escaped = escapeQueryValue(queryValue);
          const term = `(track:"${escaped}" OR album:"${escaped}")`;
          return negated ? `NOT(${term})` : term;
        }
        // The index classifies country/region tags out of `genre`, so a
        // translated genre term must target the same field the index used.
        const targetField =
          field === 'genre' && isRegionTag(queryValue)
            ? 'region'
            : field;
        const term = `${targetField}:"${escapeQueryValue(queryValue)}"`;
        return negated ? `NOT(${term})` : term;
      },
    )
    .replace(/\s+/g, ' ')
    .trim();
  return translated;
}

function daapField(field: string): string {
  switch (field.toLowerCase()) {
    case 'title':
    case 'name':
      return 'track';
    case 'album':
      return 'album';
    case 'artist':
      return 'artist';
    case 'composer':
      return 'composer';
    case 'genre':
      return 'genre';
    default:
      return field.toLowerCase();
  }
}

function unescapeDaapValue(value: string): string {
  return value.replace(/\\(["\\])/g, '$1');
}

function escapeQueryValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

/**
 * Parse the mt-daapd playlist file. Names map to translated queries; entries
 * with no mappable terms are skipped.
 */
export function parseSmartPlaylistFile(text: string): Map<string, string> {
  const queries = new Map<string, string>();
  const pattern = /"((?:[^"\\]|\\.)*)"\s*\{([\s\S]*?)\}/g;
  for (const match of text.matchAll(pattern)) {
    const name = (match[1] ? unescapeDaapValue(match[1]) : '').trim();
    const expression = match[2] ?? '';
    if (!name) continue;
    const query = translateDaapExpression(expression);
    if (query) queries.set(name, query);
  }
  return queries;
}

function readSmartFile(file: string): Map<string, string> {
  try {
    return parseSmartPlaylistFile(fs.readFileSync(file, 'utf8'));
  } catch {
    // Smart playlist files are optional.
    return new Map();
  }
}

/** Read the shared file and every <user>/playlists/smart.playlist. */
function readSmartSnapshot(
  sharedFile: string,
  usersRoot: string,
): SmartPlaylistSnapshot {
  const shared = readSmartFile(sharedFile);
  const personal = new Map<string, Map<string, string>>();
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(usersRoot, { withFileTypes: true });
  } catch {
    // The per-user hierarchy is optional.
  }
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const queries = readSmartFile(
      path.join(usersRoot, entry.name, 'playlists', 'smart.playlist'),
    );
    if (queries.size > 0) personal.set(entry.name, queries);
  }
  return { loadedAt: Date.now(), shared, personal };
}

/**
 * Without an account-to-user-id mapping in the client, resolve a personal
 * query by its playlist name. Conflicting definitions from different users
 * are deliberately ignored.
 */
function personalQueryByName(
  snapshot: SmartPlaylistSnapshot,
  name: string,
): string | undefined {
  const queries = new Set<string>();
  for (const map of snapshot.personal.values()) {
    const query = map.get(name);
    if (query) queries.add(query);
  }
  return queries.size === 1 ? [...queries][0] : undefined;
}

/**
 * Pick the user's smart-file by matching their personal smart-playlist names.
 * A unique best match is used; ties fall back to the per-name resolver.
 */
function selectPersonalQueries(
  snapshot: SmartPlaylistSnapshot,
  playlists: readonly DsmPlaylist[],
): ReadonlyMap<string, string> | undefined {
  const names = new Set(
    playlists
      .filter(
        (playlist) =>
          playlist.library === 'personal' && playlist.type === 'smart',
      )
      .map((playlist) => playlist.name),
  );
  if (names.size === 0) return undefined;

  let bestScore = 0;
  let best: Map<string, string> | undefined;
  let tied = false;
  for (const map of snapshot.personal.values()) {
    let score = 0;
    for (const name of names) {
      if (map.has(name)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = map;
      tied = false;
    } else if (score === bestScore && score > 0) {
      tied = true;
    }
  }
  return bestScore > 0 && !tied ? best : undefined;
}

function accessState(
  target: string,
  expected: 'file' | 'directory',
): string {
  try {
    const stat = fs.statSync(target);
    if (expected === 'file' && !stat.isFile()) return 'not a file';
    if (expected === 'directory' && !stat.isDirectory()) {
      return 'not a directory';
    }
    fs.accessSync(
      target,
      expected === 'file'
        ? fs.constants.R_OK
        : fs.constants.R_OK | fs.constants.X_OK,
    );
    return 'readable';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    return 'unreadable';
  }
}

function playlistSummary(
  playlist: DsmPlaylist,
  snapshot: SmartPlaylistSnapshot,
  personalQueries?: ReadonlyMap<string, string>,
  allowUniquePersonal = false,
): PlaylistSummary {
  const summary: PlaylistSummary = {
    id: playlist.id,
    name: playlist.name,
    library: playlist.library,
    type: playlist.type,
  };
  if (playlist.type === 'smart') {
    const query =
      playlist.library === 'shared'
        ? snapshot.shared.get(playlist.name)
        : (personalQueries?.get(playlist.name) ??
          (allowUniquePersonal
            ? personalQueryByName(snapshot, playlist.name)
            : undefined));
    if (query) summary.query = query;
  }
  return summary;
}

function playlistLibrary(id: string): 'personal' | 'shared' | null {
  if (id.startsWith('playlist_personal_')) return 'personal';
  if (id.startsWith('playlist_shared_')) return 'shared';
  return null;
}

function extensionOf(filePath: string): string {
  const name = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1);
}

function playlistTrack(
  song: DsmPlaylistSong,
  musicIds: ReadonlyMap<string, number>,
): PlaylistTrack {
  const tag = song.additional?.song_tag ?? {};
  const audio = song.additional?.song_audio ?? {};
  const artist = tag.artist?.trim() || tag.album_artist?.trim() || 'Unknown Artist';
  const albumArtist = tag.album_artist?.trim() || artist;
  const rawAlbum = tag.album?.trim() || '(Unknown Album)';
  const album =
    rawAlbum === '(Unknown Album)' ? rawAlbum : normalizeAlbumName(rawAlbum);
  const tags = splitTrackTags(tag.genre ?? null);
  const composer = tag.composer?.trim() || null;
  return {
    id: song.id,
    musicId: musicIds.get(song.path) ?? null,
    title: song.title,
    artist,
    artists: parseArtists(artist),
    album,
    albumArtist,
    albumKey: albumKey(album, albumArtist),
    composer,
    composers: parseComposers(composer),
    genres: tags.genres,
    regions: tags.regions,
    year: Number.isInteger(tag.year) && (tag.year ?? 0) > 0 ? tag.year ?? null : null,
    track: Number.isInteger(tag.track) ? tag.track ?? null : null,
    disc: Number.isInteger(tag.disc) ? tag.disc ?? null : null,
    duration: Number.isFinite(audio.duration) ? audio.duration ?? null : null,
    playable: isPlayableAudioExtension(extensionOf(song.path)),
  };
}

/**
 * Playlist reads are live from AudioStation; nothing is written to the SQLite
 * index. Public/shared lists use the service account, while personal lists
 * require the signed-in user's client.
 */
export class PlaylistService {
  private readonly serviceClient: DsmClient | null;
  private readonly listCache = new Map<string, CacheEntry<PlaylistsResponse>>();
  private readonly pageCache = new Map<string, CacheEntry<PlaylistTracksResponse>>();
  private smartCache: SmartPlaylistSnapshot = {
    loadedAt: 0,
    shared: new Map(),
    personal: new Map(),
  };

  constructor(
    private readonly smartFile = config.smartPlaylistFile,
    private readonly smartFolder = config.smartPlaylistFolder,
  ) {
    this.serviceClient = config.dsm ? new DsmClient(config.dsm) : null;
    console.log(
      this.serviceClient
        ? '[playlists] AudioStation playlists enabled'
        : '[playlists] AudioStation playlists disabled (no DSM service account)',
    );
    if (this.serviceClient) {
      console.log(
        `[playlists] smart-playlist definitions: ` +
          `shared file ${this.smartFile}: ${accessState(this.smartFile, 'file')}; ` +
          `personal root ${this.smartFolder}: ${accessState(this.smartFolder, 'directory')}`,
      );
    }
  }

  /** Whether the service account can list shared playlists. */
  get enabled(): boolean {
    return this.serviceClient !== null;
  }

  async list(
    source: PlaylistSource | null,
    cacheKey: string,
    includePersonal: boolean,
    refresh = false,
  ): Promise<PlaylistsResponse> {
    const client = source ?? this.serviceClient;
    if (!client) {
      throw new Error(
        'Playlists require a DSM service account or a signed-in user',
      );
    }
    const key = `${includePersonal ? 'user' : 'public'}\u0000${cacheKey}`;
    const cached = refresh ? null : this.cached(this.listCache, key);
    if (cached) return cached;

    const smartSnapshot = this.smartSnapshot();
    const raw = await client.listPlaylists();
    const personalQueries = selectPersonalQueries(smartSnapshot, raw);
    const personal: PlaylistSummary[] = [];
    const shared: PlaylistSummary[] = [];
    for (const playlist of raw) {
      if (isHiddenPlaylist(playlist)) continue;
      if (playlist.library === 'personal' && !includePersonal) continue;
      const summary = playlistSummary(
        playlist,
        smartSnapshot,
        personalQueries,
        true,
      );
      if (summary.library === 'personal') personal.push(summary);
      else shared.push(summary);
    }
    const value: PlaylistsResponse = { personal, shared, pinned: [] };
    this.store(this.listCache, key, value, LIST_TTL_MS, MAX_CACHED_LISTS);
    return value;
  }

  async tracks(
    source: PlaylistSource | null,
    cacheKey: string,
    id: string,
    offset: number,
    limit: number,
    refresh = false,
  ): Promise<PlaylistTracksResponse> {
    const library = playlistLibrary(id);
    if (!library) throw new Error('Invalid playlist id');
    if (library === 'personal' && !source) {
      throw new Error('Personal playlists require a signed-in user');
    }
    const client = source ?? this.serviceClient;
    if (!client) {
      throw new Error(
        'Playlists require a DSM service account or a signed-in user',
      );
    }

    const key = `${cacheKey}\u0000${id}\u0000${offset}\u0000${limit}`;
    const cached = refresh ? null : this.cached(this.pageCache, key);
    if (cached) return cached;

    // AudioStation resolves personal smart playlists through its shared
    // library; the response still identifies the playlist as personal.
    const apiLibrary =
      library === 'personal' && id.includes('_smart/') ? 'shared' : library;
    const page = await client.getPlaylist(id, apiLibrary, offset, limit);
    if (isHiddenPlaylist(page.playlist)) {
      throw new DsmError('Playlist not found', 412);
    }
    const musicIds = await loadMusicIdsForSharePaths(
      page.songs.map((song) => song.path),
    );
    const smartSnapshot = this.smartSnapshot();
    const value: PlaylistTracksResponse = {
      playlist: playlistSummary(page.playlist, smartSnapshot, undefined, true),
      total: page.total,
      offset,
      limit,
      tracks: page.songs.map((song) => playlistTrack(song, musicIds)),
    };
    this.store(this.pageCache, key, value, PAGE_TTL_MS, MAX_CACHED_PAGES);
    return value;
  }

  private smartSnapshot(): SmartPlaylistSnapshot {
    if (Date.now() - this.smartCache.loadedAt < SMART_FILE_TTL_MS) {
      return this.smartCache;
    }
    this.smartCache = readSmartSnapshot(this.smartFile, this.smartFolder);
    return this.smartCache;
  }

  private cached<T>(
    cache: Map<string, CacheEntry<T>>,
    key: string,
  ): T | null {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      cache.delete(key);
      return null;
    }
    // Refresh the insertion order for the oldest-entry eviction below.
    cache.delete(key);
    cache.set(key, entry);
    return entry.value;
  }

  private store<T>(
    cache: Map<string, CacheEntry<T>>,
    key: string,
    value: T,
    ttlMs: number,
    maxEntries: number,
  ): void {
    cache.set(key, { value, expiresAt: Date.now() + ttlMs });
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
}

export const playlists = new PlaylistService();
