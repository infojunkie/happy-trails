import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { Request } from 'express';
import type { AppDependencies } from '../../src/server/app.js';
import {
  comparePdfEntries,
  isPdfRelativePath,
  pdfEntryFor,
} from '../../src/server/artwork.js';
import type { AlbumRow, TrackIndexRow, TrackRow } from '../../src/server/db.js';
import { albumKey, normalizeAlbumName } from '../../src/server/search.js';
import type {
  AudioStream,
  CoverImage,
  DsmClient,
  DsmPin,
} from '../../src/server/dsm.js';
import type {
  PlaylistSummary,
  PlaylistTrack,
  PlaylistTracksResponse,
  PlaylistsResponse,
} from '../../src/shared/types.js';
import { DsmError } from '../../src/server/dsm.js';
import { pinItem } from '../../src/server/pins.js';
import {
  SqliteIndex,
  type BuildOptions,
} from '../../src/server/sqlite.js';
import type { LibraryStatus } from '../../src/shared/types.js';

export const fixtureRows: AlbumRow[] = [
  {
    album: 'Abbey Road',
    artist: 'The Beatles',
    year: 1969,
    track_count: 17,
    duration: 2800,
    latest: '2024-01-10T10:00:00',
    genres: 'Rock,Pop',
    track_artists: ['The Beatles'],
    composers: ['John Lennon, Paul McCartney', 'George Harrison'],
    comments: ['https://example.com/abbey-road', 'Original mix notes'],
    cover_path: 'covers/abbey.jpg',
    title_track: false,
  },
  {
    album: 'Abbey Road // Bonus Tracks',
    artist: 'The Beatles',
    year: 1969,
    track_count: 3,
    duration: 540,
    latest: '2024-02-10T10:00:00',
    genres: 'Rock',
    track_artists: ['The Beatles'],
    composers: ['George Harrison'],
    comments: ['https://example.com/abbey-road', 'Bonus disc notes'],
    cover_path: 'covers/abbey-bonus.jpg',
    title_track: false,
  },
  {
    album: 'Kind of Blue',
    artist: 'Miles Davis',
    year: 1959,
    track_count: 5,
    duration: 2700,
    latest: '2023-04-01T10:00:00',
    genres: 'Jazz,USA',
    track_artists: ['Miles Davis', 'John Coltrane'],
    composers: ['Miles Davis'],
    comments: ['UDSACD 2122'],
    cover_path: 'covers/kind.jpg',
    title_track: false,
  },
  {
    album: 'Getz/Gilberto',
    artist: 'Stan Getz & João Gilberto',
    year: 1964,
    track_count: 8,
    duration: 2100,
    latest: '2024-05-01T10:00:00',
    genres: 'Jazz,Bossa Nova,Brazil',
    track_artists: ['Stan Getz', 'João Gilberto', 'Antonio Carlos Jobim'],
    composers: ['Antonio Carlos Jobim, Vinicius de Moraes'],
    comments: [],
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Songhai',
    artist: 'Ketama, Toumani Diabaté, Danny Thompson',
    year: 1988,
    track_count: 7,
    duration: 2500,
    latest: '2022-01-01T10:00:00',
    genres: 'Flamenco,Folk,Mali,Spain',
    track_artists: ['Ketama', 'Toumani Diabaté', 'Danny Thompson'],
    composers: ['Toumani Diabaté'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Björk',
    artist: 'Björk',
    year: 1993,
    track_count: 11,
    duration: 2900,
    latest: '2021-01-01T10:00:00',
    genres: 'Pop,Electronic,Iceland',
    track_artists: ['Björk'],
    composers: ['Björk'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Ask Me Now',
    artist: 'Michał Urbaniak',
    year: 2010,
    track_count: 9,
    duration: 3200,
    latest: '2020-01-01T10:00:00',
    genres: 'Jazz,Poland',
    track_artists: ['Michał Urbaniak'],
    composers: ['Thelonious Monk'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Grace',
    artist: 'Søren Lee & Rick Margitza',
    year: 2015,
    track_count: 8,
    duration: 3000,
    latest: '2019-01-01T10:00:00',
    genres: 'Jazz,Denmark',
    track_artists: ['Søren Lee', 'Rick Margitza'],
    composers: ['Søren Lee'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Live at Abbey Road',
    artist: 'Laurie Holloway Trio',
    year: 2015,
    track_count: 1,
    duration: 529,
    latest: '2024-12-19T23:29:30',
    genres: 'Jazz,England',
    track_artists: ['Laurie Holloway Trio'],
    composers: ['Laurie Holloway'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Live At Abbey Road',
    artist: 'RJ Thompson',
    year: 2023,
    track_count: 1,
    duration: 356,
    latest: '2023-07-01T15:23:29',
    genres: 'Rock,England',
    track_artists: ['RJ Thompson'],
    composers: ['RJ Thompson'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Corsica',
    artist: 'I Muvrini',
    year: 2000,
    track_count: 10,
    duration: 2800,
    latest: '2018-01-01T10:00:00',
    genres: 'Folk,Corsica,France',
    track_artists: ['I Muvrini'],
    composers: ['Traditional'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Catalonia',
    artist: 'Sopa de Cabra',
    year: 2005,
    track_count: 12,
    duration: 3100,
    latest: '2017-01-01T10:00:00',
    genres: 'Rock,Catalonia,Spain',
    track_artists: ['Sopa de Cabra'],
    composers: ['Gerard Quintana'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'London Calling',
    artist: 'The Clash',
    year: 1979,
    track_count: 19,
    duration: 3900,
    latest: '2016-01-01T10:00:00',
    genres: 'Rock,Punk,England',
    track_artists: ['The Clash'],
    composers: ['Joe Strummer, Mick Jones'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: "That's the Way of the World",
    artist: 'Earth, Wind & Fire',
    year: 1975,
    track_count: 8,
    duration: 2400,
    latest: '2015-01-01T10:00:00',
    genres: 'Soul,Funk,USA',
    track_artists: ['Earth, Wind & Fire'],
    composers: ['Maurice White'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Blue Train {Blue Note}',
    artist: 'John Coltrane',
    year: 1958,
    track_count: 5,
    duration: 2500,
    latest: '2014-06-01T10:00:00',
    genres: 'Jazz,USA',
    track_artists: ['John Coltrane'],
    composers: ['John Coltrane'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'A Love Supreme {Rock Candy}',
    artist: 'John Coltrane',
    year: 1965,
    track_count: 4,
    duration: 2100,
    latest: '2014-07-01T10:00:00',
    genres: 'Jazz,USA',
    track_artists: ['John Coltrane'],
    composers: ['John Coltrane'],
    comments: null,
    cover_path: '',
    title_track: false,
  },
  {
    album: 'Putumayo - Family Gathering',
    artist: 'Various Artists',
    year: 2015,
    track_count: 3,
    duration: 600,
    latest: '2013-03-01T10:00:00',
    genres: 'Folk,Iceland,Denmark',
    track_artists: ['Various Artists'],
    composers: null,
    comments: null,
    cover_path: '',
    title_track: false,
  },
];

function track(
  id: number,
  title: string,
  overrides: Partial<TrackRow> = {},
): TrackRow {
  return {
    id,
    title,
    artist: 'The Beatles',
    album_artist: 'The Beatles',
    composer: null,
    source_album: 'Abbey Road',
    genre: 'Rock,Pop',
    year: 1969,
    track: id,
    disc: 1,
    duration: 200,
    bitrate: 320000,
    frequency: 44100,
    format: 'flac',
    ...overrides,
  };
}

export const fixtureTracks = new Map<string, TrackRow[]>([
  [
    'Abbey Road\u0000The Beatles',
    [
      track(1, 'Come Together', {
        composer: 'John Lennon, Paul McCartney',
      }),
      track(2, 'Something', {
        composer: 'George Harrison',
      }),
      track(3, 'While My Guitar Gently Weeps', {
        artist: 'The Beatles feat. Eric Clapton',
        composer: 'George Harrison',
      }),
      track(4, "Maxwell's Silver Hammer", {
        composer: 'The Beatles',
        format: 'wma',
      }),
      track(5, 'Come Together (Take 1)', {
        composer: 'John Lennon, Paul McCartney',
        source_album: 'Abbey Road // Bonus Tracks',
        track: 1,
        disc: 1,
        duration: 300,
      }),
    ],
  ],
  [
    'Kind of Blue\u0000Miles Davis',
    [
      track(10, 'So What', {
        artist: 'Miles Davis',
        album_artist: 'Miles Davis',
        source_album: 'Kind of Blue',
        genre: 'Jazz',
        year: 1959,
        track: 1,
        disc: 1,
        composer: 'Miles Davis',
      }),
      track(11, 'Freddie Freeloader', {
        artist: 'Miles Davis',
        album_artist: 'Miles Davis',
        source_album: 'Kind of Blue',
        genre: 'Jazz',
        year: 1959,
        track: 2,
        disc: 1,
        composer: 'Miles Davis',
      }),
    ],
  ],
  [
    'Getz/Gilberto\u0000Stan Getz & João Gilberto',
    [
      track(20, 'The Girl from Ipanema', {
        artist: 'Stan Getz & João Gilberto',
        album_artist: 'Stan Getz & João Gilberto',
        source_album: 'Getz/Gilberto',
        genre: 'Jazz,Bossa Nova',
        year: 1964,
        track: 1,
        disc: 1,
        composer: 'Antonio Carlos Jobim, Vinicius de Moraes',
      }),
    ],
  ],
  [
    'Songhai\u0000Ketama, Toumani Diabaté, Danny Thompson',
    [
      track(30, 'Songhai', {
        artist: 'Ketama, Toumani Diabaté, Danny Thompson',
        album_artist: 'Ketama, Toumani Diabaté, Danny Thompson',
        source_album: 'Songhai',
        genre: 'Flamenco,Folk',
        year: 1988,
        track: 1,
        disc: 1,
        composer: 'Toumani Diabaté',
      }),
    ],
  ],
  [
    'Blue Train {Blue Note}\u0000John Coltrane',
    [
      track(40, 'Blue Train', {
        artist: 'John Coltrane',
        album_artist: 'John Coltrane',
        source_album: 'Blue Train {Blue Note}',
        genre: 'Jazz',
        year: 1958,
        track: 1,
        disc: 1,
        composer: 'John Coltrane',
      }),
    ],
  ],
  [
    'World Sampler\u0000Various Artists',
    [
      track(100, 'World Sampler Track 1', {
        artist: 'Various Artists',
        album_artist: 'Various Artists',
        source_album: 'World Sampler',
        genre:
          'Folk,Pop,Jazz,Blues,Soul,Funk,Rock,Reggae,Brazil,France,Spain,Italy,Germany,Portugal,Japan,USA',
        year: 2020,
        track: 1,
        disc: 1,
        duration: 240,
      }),
    ],
  ],
  [
    'Putumayo - Family Gathering\u0000Various Artists',
    [
      track(50, 'Icelandic Track', {
        artist: 'Various Artists',
        album_artist: 'Various Artists',
        source_album: 'Putumayo - Family Gathering',
        genre: 'Folk,Iceland',
        year: 2015,
        track: 1,
        disc: 1,
        duration: 200,
      }),
      track(51, 'Nordic Track', {
        artist: 'Various Artists',
        album_artist: 'Various Artists',
        source_album: 'Putumayo - Family Gathering',
        genre: 'Folk,Denmark',
        year: 2015,
        track: 2,
        disc: 1,
        duration: 200,
      }),
      track(52, 'Other Track', {
        artist: 'Various Artists',
        album_artist: 'Various Artists',
        source_album: 'Putumayo - Family Gathering',
        genre: 'Folk',
        year: 2015,
        track: 3,
        disc: 1,
        duration: 200,
      }),
    ],
  ],
]);

/**
 * Build one indexed track per `track_count` for every fixture album. Albums
 * with hand-written dialog tracks reuse those titles, and the rest get
 * deterministic filler, so `sum(tracks per album) === track_count`.
 */
function buildFixtureTrackRows(
  rows: AlbumRow[],
  trackSeries?: Map<string, string>,
): TrackIndexRow[] {
  const tracks: TrackIndexRow[] = [];
  let generatedId = 1_000_000;

  for (const row of rows) {
    const merged = normalizeAlbumName(row.album ?? '');
    const key = `${merged}\u0000${row.artist}`;
    const seriesName = trackSeries?.get(row.album ?? '');
    const trackSeriesNames = seriesName ? [seriesName] : [];
    const explicit = (fixtureTracks.get(key) ?? []).filter(
      (track) => (track.source_album ?? '') === (row.album ?? ''),
    );

    for (let index = 0; index < row.track_count; index += 1) {
      const source = explicit[index];
      tracks.push(
        source
          ? {
              id: source.id,
              title: source.title,
              artist: source.artist,
              album_artist: source.album_artist,
              source_album: source.source_album,
              composer: source.composer,
              genre: source.genre,
              year: source.year,
              track: source.track,
              disc: source.disc,
              duration: source.duration,
              date: row.latest,
              format: source.format,
              track_series: trackSeriesNames,
            }
          : {
              id: generatedId++,
              title: `${row.album ?? '(Unknown Album)'} Track ${index + 1}`,
              artist: row.track_artists?.[0] ?? row.artist,
              album_artist: row.artist,
              source_album: row.album,
              composer: row.composers?.[0] ?? null,
              genre: row.genres,
              year: row.year,
              track: index + 1,
              disc: 1,
              duration: 180,
              date: row.latest,
              format: 'flac',
              track_series: trackSeriesNames,
            },
      );
    }
  }

  return tracks;
}

export interface FixtureOptions {
  authEnabled?: boolean;
  loginError?: Error | null;
  playbackUrl?: string | null;
  playbackError?: Error | null;
  audioStationLinkEnabled?: boolean;
  screenWakeLockEnabled?: boolean;
  /** Raw bytes returned by the fake native stream endpoint, or null for 404. */
  audioStream?: Buffer | null;
  audioStreamContentType?: string;
  streamError?: Error | null;
  coverImages?: Map<string, CoverImage>;
  /** Representative track path → PDF filename → bytes for the album folder. */
  artworkFiles?: Map<string, Map<string, Buffer>>;
  /** Full-resolution covers keyed by the representative track path. */
  originalCoverImages?: Map<string, { body: Buffer; contentType: string }>;
  ready?: boolean;
  /** Results per page exposed by /api/status and used by the fixture app. */
  pageSize?: number;
  /** Full-screen Cover Flow interval exposed by /api/status. */
  coverflowIntervalMs?: number;
  searchHistoryLimit?: number;
  /** Track-level series names keyed by album title. */
  trackSeries?: Map<string, string>;
  /** Whether the fixture exposes the Playlists mode. */
  playlistsEnabled?: boolean;
  /** Raw AudioStation pins returned by the fake session. */
  pinItems?: DsmPin[];
  extraRows?: AlbumRow[];
  /** Explicit tracks returned by loadTracks for extra fixture albums. */
  extraTracks?: Map<string, TrackRow[]>;
  /** Origins allowed to select an origin-based playback redirect target. */
  allowedFrontendOrigins?: string[];
  /** Express "trust proxy" value; false by default in fixtures. */
  trustProxy?: boolean | number | string;
  /** Canonical origin used for social-card URLs; null uses the request. */
  publicBaseUrl?: string | null;
  /** Build the fixture index at this path instead of `:memory:`. */
  indexDbPath?: string;
  /** Build overrides, including the stored fingerprint and build signature. */
  indexBuildOptions?: BuildOptions;
}

export interface FixtureContext {
  index: SqliteIndex;
  dependencies: AppDependencies;
  playbackCalls: Array<{ album: string; artist: string }>;
  playbackQueries: Array<string | null>;
  trackPlaybackCalls: number[];
  playbackOrigins: Array<string | null>;
  streamCalls: Array<{
    musicId: number;
    range: string | undefined;
    ifRange: string | undefined;
    method: 'GET' | 'HEAD';
  }>;
  coverCalls: string[];
  artworkCalls: string[];
  artworkDownloadCalls: string[];
  artworkRangeCalls: Array<string | undefined>;
  originalCoverCalls: string[];
  originalCoverRangeCalls: Array<string | undefined>;
  close(): void;
}

function parseCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export async function createFixtureContext(
  options: FixtureOptions = {},
): Promise<FixtureContext> {
  const rows = [...fixtureRows, ...(options.extraRows ?? [])].map((row) => ({
    ...row,
    track_artists: row.track_artists ? [...row.track_artists] : row.track_artists,
    composers: row.composers ? [...row.composers] : row.composers,
    comments: row.comments ? [...row.comments] : row.comments,
  }));
  const index = await SqliteIndex.build(
    rows,
    buildFixtureTrackRows(rows, options.trackSeries),
    1,
    options.indexDbPath,
    options.indexBuildOptions,
  );
  const tracksByKey = new Map<string, TrackRow[]>(fixtureTracks);
  for (const [key, tracks] of options.extraTracks ?? []) {
    tracksByKey.set(key, tracks);
  }

  function fixtureParentFolder(filePath: string): string {
    const normalized = filePath.trim().replaceAll('\\', '/').replace(/\/+$/, '');
    const separator = normalized.lastIndexOf('/');
    return separator > 0 ? normalized.slice(0, separator) : '';
  }

  function fixtureArtworkFiles(
    filePath: string,
  ): Map<string, Buffer> | undefined {
    const direct = options.artworkFiles?.get(filePath);
    if (direct) return direct;
    return options.artworkFiles?.get(fixtureParentFolder(filePath));
  }

  function fixtureOriginalCover(
    filePath: string,
  ): { body: Buffer; contentType: string } | undefined {
    const direct = options.originalCoverImages?.get(filePath);
    if (direct) return direct;
    return options.originalCoverImages?.get(fixtureParentFolder(filePath));
  }

  const status: LibraryStatus = {
    ready: options.ready ?? true,
    albumCount: index.albumCount,
    trackCount: index.trackCount,
    libraryVersion: 1,
    lastRefreshed: '2026-01-01T00:00:00.000Z',
    lastCheckedAt: '2026-01-01T00:00:00.000Z',
    lastChangeReasons: [],
    allowlistWarnings: [],
    refreshing: false,
    checkIntervalMs: 60_000,
    coverflowIntervalMs: options.coverflowIntervalMs ?? 6_000,
    pageSize: options.pageSize ?? 48,
    searchHistoryLimit: options.searchHistoryLimit ?? 50,
    error: options.ready === false ? 'Fixture library is unavailable' : null,
    playbackEnabled: options.authEnabled ?? true,
    audioStationLinkEnabled:
      (options.audioStationLinkEnabled ?? false) &&
      options.playbackUrl !== null,
    screenWakeLockEnabled: options.screenWakeLockEnabled ?? true,
  };

  const sessions = new Map<
    string,
    { client: DsmClient; account: string }
  >();
  const authEnabled = options.authEnabled ?? true;
  const sessionCookie = 'mw_session';
  const userSessions: AppDependencies['userSessions'] = {
    enabled: authEnabled,
    cookieName: sessionCookie,
    async login(username: string, _password: string) {
      if (options.loginError) throw options.loginError;
      const sessionId = crypto.randomUUID();
      sessions.set(sessionId, {
        client: {} as DsmClient,
        account: username,
      });
      return { sessionId, account: username };
    },
    get(req: Request) {
      const id = parseCookie(req, sessionCookie);
      return id ? (sessions.get(id) ?? null) : null;
    },
    destroy(req: Request) {
      const id = parseCookie(req, sessionCookie);
      if (id) sessions.delete(id);
    },
    cookieOptions(_req: Request) {
      return {
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: false,
        path: '/',
        maxAge: 400 * 24 * 60 * 60_000,
      };
    },
    clearCookieOptions(_req: Request) {
      return {
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: false,
        path: '/',
      };
    },
  };

  const playbackCalls: Array<{ album: string; artist: string }> = [];
  const playbackQueries: Array<string | null> = [];
  const trackPlaybackCalls: number[] = [];
  const playbackOrigins: Array<string | null> = [];
  const streamCalls: FixtureContext['streamCalls'] = [];
  const coverCalls: string[] = [];
  const artworkCalls: string[] = [];
  const artworkDownloadCalls: string[] = [];
  const artworkRangeCalls: Array<string | undefined> = [];
  const originalCoverCalls: string[] = [];
  const originalCoverRangeCalls: Array<string | undefined> = [];
  const playbackUrl =
    options.playbackUrl === undefined
      ? 'https://audio.example/?launchApp=SYNO.SDS.AudioStation.Application'
      : options.playbackUrl;

  const fixturePlaylists = {
    personal: [
      {
        id: 'playlist_personal_normal/fixme',
        name: 'FIXME',
        library: 'personal' as const,
        type: 'normal' as const,
      },
      {
        id: 'playlist_personal_smart/fixme-characters',
        name: 'FIXME CHARACTERS',
        library: 'personal' as const,
        type: 'smart' as const,
        query: 'track:"FIXME"',
      },
    ],
    shared: [
      {
        id: 'playlist_shared_normal/boogie',
        name: 'Boogie Nite',
        library: 'shared' as const,
        type: 'normal' as const,
      },
      {
        id: 'playlist_shared_smart/bob',
        name: 'Versions - Bob Dylan',
        library: 'shared' as const,
        type: 'smart' as const,
        query: 'composer:"Bob Dylan" AND NOT(artist:"Bob Dylan")',
      },
    ],
    pinned: [],
  } satisfies PlaylistsResponse;

  const playlistTracksFor = (playlist: PlaylistSummary): PlaylistTrack[] => {
    const tracks = [
      [
        'Come Together',
        'The Beatles',
        'Abbey Road',
        200,
        'John Lennon, Paul McCartney',
        ['John Lennon', 'Paul McCartney'],
      ],
      [
        'Something',
        'The Beatles',
        'Abbey Road',
        210,
        'George Harrison',
        ['George Harrison'],
      ],
      [
        'Come Together (Take 1)',
        'The Beatles',
        'Abbey Road // Bonus Tracks',
        300,
        null,
        [],
      ],
    ] as const;
    return tracks.map(
      ([title, artist, album, duration, composer, composers], position) => ({
        id: `music_${playlist.id}_${position + 1}`,
        musicId: position + 1,
        title,
        artist,
        artists: [artist],
        album,
        albumArtist: artist,
        albumKey: albumKey(normalizeAlbumName(album), artist),
        composer,
        composers: [...composers],
        genres: ['Rock'],
        regions: [],
        year: 1969,
        track: position + 1,
        disc: 1,
        duration,
        playable: true,
      }),
    );
  };

  const allFixturePlaylists = [
    ...fixturePlaylists.personal,
    ...fixturePlaylists.shared,
  ];

  const fixturePins: DsmPin[] = options.pinItems ?? [
    {
      id: 'pin-album-abbey',
      name: 'Abbey Road',
      type: 'album',
      criteria: { album: 'Abbey Road', album_artist: 'The Beatles' },
    },
    {
      id: 'pin-artist-beatles',
      name: 'The Beatles',
      type: 'artist',
      criteria: { artist: 'The Beatles' },
    },
    {
      id: 'pin-genre-rock-usa',
      name: 'Rock, USA',
      type: 'genre',
      criteria: { genre: 'Rock, USA' },
    },
    {
      id: 'pin-playlist-boogie',
      name: 'Boogie Nite',
      type: 'playlist',
      criteria: {
        path: '/volume1/music/playlists/Boogie Nite.m3u',
        playlist: 'shared',
      },
    },
    {
      id: 'pin-folder-ignored',
      name: 'Ignored folder',
      type: 'folder',
      criteria: { folder: 'shared', path: '/volume1/music/Ignored' },
    },
    {
      id: 'pin-recent-ignored',
      name: 'Recently added',
      type: 'recently_added',
      criteria: {},
    },
  ];

  const dependencies: AppDependencies = {
    pins: {
      async list() {
        return fixturePins;
      },
      async items(_source, _cacheKey, albumFor) {
        const pins = fixturePins
          .map((pin) => pinItem(pin, albumFor))
          .filter((pin) => pin !== null);
        return { total: pins.length, allTotal: pins.length, pins };
      },
    },
    playlists: {
      enabled: options.playlistsEnabled ?? true,
      async list(_source, _cacheKey, includePersonal) {
        return {
          personal: includePersonal ? fixturePlaylists.personal : [],
          shared: fixturePlaylists.shared,
          pinned: [],
        };
      },
      async tracks(_source, _cacheKey, id, offset, limit) {
        const playlist = allFixturePlaylists.find((entry) => entry.id === id);
        if (!playlist) throw new DsmError('Playlist not found', 412);
        const tracks = playlistTracksFor(playlist);
        return {
          playlist,
          total: tracks.length,
          offset,
          limit,
          tracks: tracks.slice(offset, offset + limit),
        } satisfies PlaylistTracksResponse;
      },
    },
    library: {
      status: () => status,
      genres: () => index.genres(),
      regions: () => index.regions(),
      series: () => index.series(),
      queryAlbums: (query) => index.queryAlbums(query),
      queryTracks: (query) => index.queryTracks(query),
      queryArtists: (query) => index.queryArtists(query),
      queryAlbumTracks: (query) => index.queryAlbumTracks(query),
      albumForKey: (key) => index.albumForKey(key),
      albumMatchesQuery: (key, q) => index.albumMatchesQuery(key, q),
      coverPathFor: (album, artist) => index.coverPathFor(album, artist),
      albumFolderFor: (album, artist) => index.albumFolderFor(album, artist),
      discCoverPathFor: (album, artist, sourceKey) =>
        index.discCoverPathFor(album, artist, sourceKey),
      serieKeysFor: (album, artist) => index.serieKeysFor(album, artist),
    },
    loadTracks: async (album, artist) => {
      return tracksByKey.get(`${album}\u0000${artist}`) ?? [];
    },
    covers: {
      getCover: async (filePath) => {
        coverCalls.push(filePath);
        return options.coverImages?.get(filePath) ?? null;
      },
    },
    artwork: {
      listArtworks: async (filePath) => {
        artworkCalls.push(filePath);
        const files = fixtureArtworkFiles(filePath);
        if (!files) return [];
        return [...files.keys()]
          .filter((name) => isPdfRelativePath(name))
          .map((name) => pdfEntryFor(name))
          .sort(comparePdfEntries);
      },
      openArtwork: async (filePath, filename, range) => {
        artworkDownloadCalls.push(filename);
        artworkRangeCalls.push(range);
        const body = fixtureArtworkFiles(filePath)?.get(filename);
        if (!body) return null;
        return {
          stream: Readable.from(body),
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(body.length),
          },
        };
      },
      openOriginalCover: async (filePath, range) => {
        const exact = options.originalCoverImages?.get(filePath);
        const image = fixtureOriginalCover(filePath);
        const calledPath = exact
          ? filePath
          : image
            ? fixtureParentFolder(filePath)
            : filePath;
        originalCoverCalls.push(calledPath);
        originalCoverRangeCalls.push(range);
        if (!image) return null;
        return {
          stream: Readable.from(image.body),
          status: 200,
          headers: {
            'content-type': image.contentType,
            'content-length': String(image.body.length),
          },
        };
      },
      originalCoverFile: async (filePath) => {
        if (options.originalCoverImages?.has(filePath)) return filePath;
        if (fixtureOriginalCover(filePath)) return fixtureParentFolder(filePath);
        return null;
      },
      coverFilesEqual: async (left, right) => {
        if (left === right) return true;
        const leftImage =
          options.originalCoverImages?.get(left) ??
          options.originalCoverImages?.get(fixtureParentFolder(left));
        const rightImage =
          options.originalCoverImages?.get(right) ??
          options.originalCoverImages?.get(fixtureParentFolder(right));
        return (
          leftImage !== undefined &&
          rightImage !== undefined &&
          leftImage.body.equals(rightImage.body)
        );
      },
    },
    userSessions,
    playback: {
      enabled:
        (options.audioStationLinkEnabled ?? false) &&
        playbackUrl !== null,
      audioStationUrlFor: (origin) => {
        playbackOrigins.push(origin);
        return playbackUrl;
      },
      playAlbum: async (_client, album, artist, query = null) => {
        if (options.playbackError) throw options.playbackError;
        playbackCalls.push({ album, artist });
        playbackQueries.push(query);
        return 1;
      },
      playTrack: async (_client, musicId) => {
        if (options.playbackError) throw options.playbackError;
        trackPlaybackCalls.push(musicId);
        return 1;
      },
      openStream: async (_client, musicId, streamOptions = {}) => {
        streamCalls.push({
          musicId,
          range: streamOptions.range,
          ifRange: streamOptions.ifRange,
          method: streamOptions.method ?? 'GET',
        });
        if (options.streamError) throw options.streamError;
        const audioStream = options.audioStream;
        if (!audioStream) return null;

        const total = audioStream.length;
        const contentType =
          options.audioStreamContentType ?? 'audio/x-flac';
        const headers: Record<string, string> = {
          'content-type': contentType,
          'accept-ranges': 'bytes',
        };
        const method = streamOptions.method ?? 'GET';
        let status = 200;
        let body = audioStream;

        if (streamOptions.range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(streamOptions.range.trim());
          if (match) {
            const startRaw = match[1] ?? '';
            const endRaw = match[2] ?? '';
            let start = startRaw ? Number(startRaw) : 0;
            let end = endRaw ? Number(endRaw) : total - 1;
            if (!startRaw && endRaw) {
              start = Math.max(0, total - Number(endRaw));
              end = total - 1;
            }
            if (start >= total || start < 0) {
              return {
                stream: Readable.from([]),
                status: 416,
                headers: { ...headers, 'content-range': `bytes */${total}` },
              } satisfies AudioStream;
            }
            end = Math.min(end, total - 1);
            body = audioStream.subarray(start, end + 1);
            status = 206;
            headers['content-range'] = `bytes ${start}-${end}/${total}`;
          }
        }

        headers['content-length'] = String(body.length);
        return {
          stream: Readable.from(method === 'HEAD' ? [] : body),
          status,
          headers,
        } satisfies AudioStream;
      },
    },
    config: {
      defaultPageSize: options.pageSize ?? 48,
      maxPageSize: 200,
      dsmUrl: authEnabled ? 'https://dsm.example' : null,
      dsmFrontendAllowedOrigins: options.allowedFrontendOrigins ?? [],
      publicBaseUrl: options.publicBaseUrl ?? null,
      trustProxy: options.trustProxy ?? false,
    },
  };

  return {
    index,
    dependencies,
    playbackCalls,
    playbackQueries,
    trackPlaybackCalls,
    playbackOrigins,
    streamCalls,
    coverCalls,
    artworkCalls,
    artworkDownloadCalls,
    artworkRangeCalls,
    originalCoverCalls,
    originalCoverRangeCalls,
    close: () => index.close(),
  };
}

export { DsmError };
