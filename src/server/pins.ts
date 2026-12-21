import type {
  AlbumSummary,
  PinItem,
  PinsResponse,
  PlaylistSummary,
  SearchFallback,
} from '../shared/types.js';
import { foldSearch } from '../shared/text.js';
import type { DsmPin } from './dsm.js';
import { albumKey, normalizeAlbumName } from './search.js';
import { queryPlan } from './searchPlan.js';
import type { AlbumsQuery, AlbumsResult } from './sqlite.js';
import { splitTrackTags } from './trackSearch.js';

const PIN_TTL_MS = 60_000;
const MAX_CACHED_LISTS = 64;

/** The pin operation needed from a DSM client (real or fake). */
export interface PinSource {
  listPins(): Promise<DsmPin[]>;
}

export type AlbumLookup = (key: string) => AlbumSummary | null;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function escapeQueryValue(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function term(field: 'album' | 'artist' | 'genre' | 'region', value: string): string {
  return `${field}:"${escapeQueryValue(value)}"`;
}

/** Build the query for a raw genre pin using the index's genre/region split. */
export function genrePinQuery(genre: string): string | null {
  const { genres, regions } = splitTrackTags(genre);
  const terms = [
    ...genres.map((value) => term('genre', value)),
    ...regions.map((value) => term('region', value)),
  ];
  return terms.length > 0 ? terms.join(' AND ') : null;
}

function artistPinQuery(artist: string): string {
  return term('artist', artist);
}

function albumPinQuery(album: string, artist: string): string {
  const albumTerm = term('album', album);
  return artist ? `${albumTerm} AND ${term('artist', artist)}` : albumTerm;
}

function albumPinKey(album: string, artist: string): string {
  return albumKey(normalizeAlbumName(album), artist || 'Unknown Artist');
}

/** Normalize one raw pin for the Pins mode, or null when unsupported. */
export function pinItem(
  pin: DsmPin,
  albumFor: AlbumLookup,
): PinItem | null {
  const type = pin.type.toLowerCase();

  if (type === 'album') {
    const album = stringValue(pin.criteria.album);
    if (!album) return null;
    const artist =
      stringValue(pin.criteria.album_artist) ??
      stringValue(pin.criteria.artist) ??
      '';
    const summary = albumFor(albumPinKey(album, artist));
    return {
      id: pin.id,
      type: 'album',
      name: pin.name || album,
      ...(summary ? { album: summary } : {}),
      ...(summary ? {} : { query: albumPinQuery(album, artist) }),
    };
  }

  if (type === 'artist') {
    const artist = stringValue(pin.criteria.artist) ?? pin.name;
    if (!artist) return null;
    return {
      id: pin.id,
      type: 'artist',
      name: pin.name || artist,
      query: artistPinQuery(artist),
    };
  }

  if (type === 'genre') {
    const genre = stringValue(pin.criteria.genre) ?? pin.name;
    if (!genre) return null;
    const query = genrePinQuery(genre);
    if (!query) return null;
    return { id: pin.id, type: 'genre', name: pin.name || genre, query };
  }

  return null;
}

function nameKey(value: string): string {
  return foldSearch(value).replace(/\s+/g, ' ').trim();
}

function playlistPathName(path: string): string {
  const base = path.split('/').pop() ?? '';
  return base.replace(/\.m3u8?$/i, '');
}

function pinnedPlaylistLibrary(
  rawPlaylist: string | undefined,
): 'personal' | 'shared' | undefined {
  if (rawPlaylist === 'personal' || rawPlaylist === 'shared') {
    return rawPlaylist;
  }
  if (rawPlaylist?.startsWith('playlist_personal_')) return 'personal';
  if (rawPlaylist?.startsWith('playlist_shared_')) return 'shared';
  return undefined;
}

function findPlaylist(
  byId: ReadonlyMap<string, PlaylistSummary>,
  byName: ReadonlyMap<string, readonly PlaylistSummary[]>,
  name: string,
  library: 'personal' | 'shared' | undefined,
): PlaylistSummary | undefined {
  const matches = byName.get(nameKey(name)) ?? [];
  return library
    ? matches.find((playlist) => playlist.library === library)
    : matches[0];
}

/** Resolve playlist pins against the playlist list, preserving pin order. */
export function resolvePinnedPlaylists(
  pins: readonly DsmPin[],
  playlists: readonly PlaylistSummary[],
): PlaylistSummary[] {
  const byId = new Map<string, PlaylistSummary>();
  const byName = new Map<string, PlaylistSummary[]>();
  for (const playlist of playlists) {
    byId.set(playlist.id, playlist);
    const key = nameKey(playlist.name);
    const matches = byName.get(key);
    if (matches) matches.push(playlist);
    else byName.set(key, [playlist]);
  }

  const pinned: PlaylistSummary[] = [];
  const seen = new Set<string>();
  for (const pin of pins) {
    if (pin.type.toLowerCase() !== 'playlist') continue;
    const rawPlaylist = stringValue(pin.criteria.playlist);
    const path = stringValue(pin.criteria.path);
    const library = pinnedPlaylistLibrary(rawPlaylist);
    let playlist =
      rawPlaylist?.startsWith('playlist_') === true
        ? byId.get(rawPlaylist)
        : undefined;
    if (!playlist && path) {
      playlist = findPlaylist(byId, byName, playlistPathName(path), library);
    }
    if (!playlist && pin.name) {
      playlist = findPlaylist(byId, byName, pin.name, library);
    }
    if (!playlist || seen.has(playlist.id)) continue;
    seen.add(playlist.id);
    pinned.push(playlist);
  }
  return pinned;
}

/** Library queries used to test pins against the current search. */
export interface PinSearchLibrary {
  albumMatchesQuery(key: string, q: string): boolean;
  queryAlbums(query: AlbumsQuery): AlbumsResult;
}

function quoteQueryValue(value: string): string {
  return `"${escapeQueryValue(value)}"`;
}

/**
 * A bare keyword phrase becomes separate AND terms once wrapped in
 * parentheses. Quote the implicit phrase so combining queries preserves its
 * phrase semantics.
 */
function preserveImplicitPhrase(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return '';
  const implicitPhrase = queryPlan(trimmed).implicitPhrase;
  if (!implicitPhrase || implicitPhrase.length < 2) return trimmed;
  return quoteQueryValue(implicitPhrase.join(' '));
}

/** Combine two search expressions with AND, preserving their grouping. */
export function combinePinQueries(current: string, pin: string): string {
  const left = preserveImplicitPhrase(current);
  const right = preserveImplicitPhrase(pin);
  if (!left) return right;
  if (!right) return left;
  return `(${left}) AND (${right})`;
}

function fallbackPinQuery(query: string): string | null {
  const implicitPhrase = queryPlan(query).implicitPhrase;
  if (!implicitPhrase || implicitPhrase.length < 2) return null;
  return implicitPhrase
    .map((token) => quoteQueryValue(token))
    .join(' AND ');
}

function pinMatchesQuery(
  pin: PinItem,
  query: string,
  library: PinSearchLibrary,
): boolean {
  if (pin.type === 'album' && pin.album) {
    return library.albumMatchesQuery(pin.album.key, query);
  }
  if (!pin.query) return false;
  const combined = combinePinQueries(query, pin.query);
  const result = library.queryAlbums({
    q: combined,
    sort: 'added',
    order: 'desc',
    seed: 0,
    offset: 0,
    limit: 1,
  });
  return result.total > 0;
}

export interface FilteredPins {
  pins: PinItem[];
  fallback?: SearchFallback;
}

/**
 * Keep pins whose target intersects the search query. When an implicit
 * keyword phrase matches no pins, retry with all words ANDed.
 */
export function filterPinsByQueryResult(
  pins: readonly PinItem[],
  q: string,
  library: PinSearchLibrary,
): FilteredPins {
  const query = q.trim();
  if (!query) return { pins: [...pins] };
  const exact = pins.filter((pin) => pinMatchesQuery(pin, query, library));
  if (exact.length > 0) return { pins: exact };
  const fallbackQuery = fallbackPinQuery(query);
  if (!fallbackQuery) return { pins: exact };
  const fallback = pins.filter((pin) =>
    pinMatchesQuery(pin, fallbackQuery, library),
  );
  return { pins: fallback, fallback: 'all-words' };
}

export function filterPinsByQuery(
  pins: readonly PinItem[],
  q: string,
  library: PinSearchLibrary,
): PinItem[] {
  return filterPinsByQueryResult(pins, q, library).pins;
}

/**
 * Raw AudioStation pins are cached per user for a short TTL. Playlist pins are
 * resolved against the live playlist list when needed, so renamed or removed
 * playlists do not stay pinned.
 */
export class PinService {
  private readonly cache = new Map<string, CacheEntry<DsmPin[]>>();

  async list(
    source: PinSource | null,
    cacheKey: string,
    refresh = false,
  ): Promise<DsmPin[]> {
    if (!source) return [];
    const cached = refresh ? null : this.cached(cacheKey);
    if (cached) return cached;
    const pins = await source.listPins();
    this.cache.set(cacheKey, {
      value: pins,
      expiresAt: Date.now() + PIN_TTL_MS,
    });
    while (this.cache.size > MAX_CACHED_LISTS) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return pins;
  }

  async items(
    source: PinSource | null,
    cacheKey: string,
    albumFor: AlbumLookup,
    refresh = false,
  ): Promise<PinsResponse> {
    const raw = await this.list(source, cacheKey, refresh);
    const pins = raw
      .map((pin) => pinItem(pin, albumFor))
      .filter((pin): pin is PinItem => pin !== null);
    return { total: pins.length, allTotal: pins.length, pins };
  }

  private cached(key: string): DsmPin[] | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }
}

export const pins = new PinService();
