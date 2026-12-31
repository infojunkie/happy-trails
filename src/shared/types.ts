/**
 * Types and small constants shared between the Node API and the browser client.
 * This file is compiled for both targets, so keep it dependency-free.
 */

/** Alternate interpretation used when the exact phrase had no results. */
export type SearchFallback = 'all-words';

/** One album, as returned by the album listing endpoint. */
export interface AlbumSummary {
  /** Opaque URL-safe identifier for the (album, artist) pair. */
  key: string;
  album: string;
  /** Original effective album-artist string. */
  artist: string;
  /** Individual artists parsed from `artist`. */
  artists: string[];
  year: number | null;
  trackCount: number;
  /** Total playing time in seconds. */
  duration: number;
  /** Wall-clock upload date (`YYYY-MM-DDTHH:MM:SS`) of the newest track. */
  latest: string | null;
  /** Display names of the album's genres, deduplicated. */
  genres: string[];
  /** Country/region tags from the genre column, deduplicated. */
  regions: string[];
  /** Series/label names this album belongs to, in index order. */
  series: string[];
  /** Distinct non-empty comments from the album's tracks, deduplicated. */
  comments: string[];
}

/** A PDF booklet found in the album folder. */
export interface AlbumPdf {
  /**
   * Path relative to the album folder, including its .pdf extension
   * (root PDFs use the bare filename).
   */
  name: string;
  /** Display label; child PDFs are prefixed with their relative subfolder. */
  label: string;
}

export interface AlbumPdfsResponse {
  pdfs: AlbumPdf[];
}

/** A genre, region, or series and the number of albums/tracks carrying it. */
export interface GenreFacet {
  /** Normalised, lowercase key used in URLs and filter parameters. */
  key: string;
  name: string;
  /** Visible albums carrying the tag (excludes no-album/loose collections). */
  albumCount: number;
  /**
   * Tracks carrying the tag. For genres and regions this counts each track's
   * own tags; for series it counts the tracks of albums in that series. It
   * includes tracks whose album is hidden from the Albums view, matching what
   * the same filter returns in Tracks mode.
   */
  trackCount: number;
}

export interface GenresResponse {
  totalAlbums: number;
  genres: GenreFacet[];
  regions: GenreFacet[];
  series: GenreFacet[];
  libraryVersion: number;
}

export interface AlbumsResponse {
  total: number;
  offset: number;
  limit: number;
  albums: AlbumSummary[];
  libraryVersion: number;
  /** Present when no exact phrase matched and all words were ANDed instead. */
  fallback?: SearchFallback;
}

/** One artist in the aggregated Artists view. */
export interface ArtistFacet {
  name: string;
  albumCount: number;
  trackCount: number;
}

export interface ArtistsResponse {
  total: number;
  offset: number;
  limit: number;
  artists: ArtistFacet[];
  libraryVersion: number;
  fallback?: SearchFallback;
}

/** One row in the global track search results. */
export interface TrackSummary {
  /** `music.id`; the id `/play/track/:id` accepts. */
  id: number;
  title: string;
  /** Visible artist: track artist, falling back to the album artist. */
  artist: string;
  /** Individual artists parsed from `artist`. */
  artists: string[];
  /** Composer tag from the file metadata, if present. */
  composer: string | null;
  /** Individual composer names parsed from `composer`. */
  composers: string[];
  albumArtist: string;
  /** Opaque album key for the cover and the album dialog. */
  albumKey: string;
  /** Merged album title. */
  album: string;
  year: number | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
  /** False when the browser cannot play this track's format natively. */
  playable: boolean;
  /** Display names of the album's genres, deduplicated. */
  genres: string[];
  /** Country/region tags from the album, deduplicated. */
  regions: string[];
  /** Track-level series names from TRACKS_FOLDERS, deduplicated. */
  series: string[];
}

export interface TrackSearchResponse {
  total: number;
  offset: number;
  limit: number;
  tracks: TrackSummary[];
  libraryVersion: number;
  fallback?: SearchFallback;
}

/** One AudioStation playlist in the Playlists mode. */
export interface PlaylistSummary {
  /** AudioStation playlist id, e.g. `playlist_shared_normal/346`. */
  id: string;
  name: string;
  library: 'personal' | 'shared';
  type: 'normal' | 'smart';
  /** Translated query for shared smart playlists, when definitions are available. */
  query?: string;
}

export interface PlaylistsResponse {
  personal: PlaylistSummary[];
  shared: PlaylistSummary[];
  /** Playlist pins for the signed-in user, in pin order. */
  pinned: PlaylistSummary[];
}

/** One supported AudioStation pin shown in the Pins mode. */
export interface PinItem {
  /** AudioStation pin id. */
  id: string;
  type: 'album' | 'artist' | 'genre';
  name: string;
  /** Resolved album for album pins. */
  album?: AlbumSummary;
  /** Search query for artist/genre pins and unresolved album pins. */
  query?: string;
}

export interface PinsResponse {
  /** Number of pins returned (after applying the search query, if any). */
  total: number;
  /** Number of pins before applying the search query. */
  allTotal: number;
  pins: PinItem[];
  fallback?: SearchFallback;
}

/** One track in a playlist page. */
export interface PlaylistTrack {
  /** AudioStation song id. */
  id: string;
  /** `music.id` for the native player, or null when the file is not indexed. */
  musicId: number | null;
  title: string;
  artist: string;
  /** Individual artists parsed from `artist`. */
  artists: string[];
  album: string;
  albumArtist: string;
  /** Opaque album key for the player cover and album links. */
  albumKey: string;
  composer: string | null;
  /** Individual composer names parsed from `composer`. */
  composers: string[];
  genres: string[];
  regions: string[];
  year: number | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
  /** False when the browser cannot decode this track's format. */
  playable: boolean;
}

export interface PlaylistTracksResponse {
  playlist: PlaylistSummary;
  total: number;
  offset: number;
  limit: number;
  tracks: PlaylistTrack[];
}

export interface Track {
  id: number;
  title: string;
  artist: string | null;
  /** Individual artists parsed from `artist`. */
  artists: string[];
  albumArtist: string;
  /** Composer tag from the file metadata, if present. */
  composer: string | null;
  /** Individual composer names parsed from `composer`. */
  composers: string[];
  /** Whether this track matches the active track-list search query. */
  matches: boolean;
  /**
   * Opaque key for this track's raw album source, used to request the
   * per-disc cover. Null when the track has no source key.
   */
  discCoverKey: string | null;
  genre: string | null;
  /** Genre tags from this track's own genre column. */
  genres: string[];
  /** Country/region tags from this track's own genre column. */
  regions: string[];
  year: number | null;
  track: number | null;
  disc: number | null;
  /**
   * Display label from the track's raw album title suffix (for example
   * "CD02 1982" from "Album // CD02 1982"), or null when there is none.
   */
  sourceLabel: string | null;
  duration: number | null;
  bitrate: number | null;
  frequency: number | null;
  /** False when the browser cannot play this track's format natively. */
  playable: boolean;
}

export interface TracksResponse {
  album: string;
  artist: string;
  tracks: Track[];
  fallback?: SearchFallback;
}

export interface LibraryStatus {
  ready: boolean;
  albumCount: number;
  trackCount: number;
  /** Monotonically increasing identifier for the current snapshot. */
  libraryVersion: number;
  lastRefreshed: string | null;
  lastCheckedAt: string | null;
  /** Human-readable reasons for the most recent rebuild decision. */
  lastChangeReasons: string[];
  /** Configuration warnings, such as a missing allowlist file. */
  allowlistWarnings: string[];
  /** True while a change-triggered rebuild is running. */
  refreshing: boolean;
  checkIntervalMs: number;
  /** How long each album stays visible in the full-screen Cover Flow. */
  coverflowIntervalMs: number;
  /**
   * Results per page: the default `limit` for album/track/playback queries
   * and the visible Play all queue window. Effective value of `PAGE_SIZE`
   * clamped by `MAX_PAGE_SIZE`.
   */
  pageSize: number;
  /**
   * Number of recent search queries the browser keeps in localStorage.
   * 0 disables search history. Effective value of `SEARCH_HISTORY_LIMIT`,
   * capped at 200.
   */
  searchHistoryLimit: number;
  error: string | null;
  /** True when a Synology DSM URL is configured, so users can sign in to play. */
  playbackEnabled: boolean;
  /** True when Audio Station handoff links/routes are enabled. */
  audioStationLinkEnabled: boolean;
  /**
   * True when the native player or full-screen Cover Flow may hold a screen
   * wake lock while active. The browser may still deny or release the lock
   * (visible pages only).
   */
  screenWakeLockEnabled: boolean;
}

export interface StatusResponse extends LibraryStatus {
  /** True when the request carries a valid happy-trails session. */
  authenticated: boolean;
  account: string | null;
}

export interface SessionResponse {
  authenticated: boolean;
  account: string | null;
}

export interface AboutPerson {
  name: string;
  /** http(s) URL, or null when the package entry has none. */
  url: string | null;
}

export interface AboutResponse {
  name: string;
  version: string;
  /** Version of the SQLite search-index schema built by this release. */
  schemaVersion: number;
  description: string;
  author: AboutPerson | null;
  contributors: AboutPerson[];
  issuesUrl: string | null;
  homepageUrl: string | null;
}

/**
 * Sort field; the UI labels these Added on, Released on, Artist name, Album
 * name, and Random. Random ignores the order and uses a seed.
 */
export const SORT_KEYS = ['added', 'released', 'artist', 'album', 'random'] as const;
export type SortKey = (typeof SORT_KEYS)[number];

/** Sort direction for the non-random sort fields. */
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** Largest accepted random seed; keeps the value in an unsigned 32-bit range. */
export const MAX_RANDOM_SEED = 0xffff_ffff;

/** Scope of a Play all source: per-track matches or all tracks of matching albums. */
export type PlaybackTrackMode = 'albums' | 'tracks';

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === 'string' && (SORT_KEYS as readonly string[]).includes(value);
}

export function isSortOrder(value: unknown): value is SortOrder {
  return (
    typeof value === 'string' &&
    (SORT_ORDERS as readonly string[]).includes(value)
  );
}

export const FILTER_MODES = ['any', 'all'] as const;
export type FilterMode = (typeof FILTER_MODES)[number];

export function isFilterMode(value: unknown): value is FilterMode {
  return (
    typeof value === 'string' &&
    (FILTER_MODES as readonly string[]).includes(value)
  );
}
