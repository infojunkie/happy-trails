import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type {
  AlbumSummary,
  ArtistFacet,
  GenreFacet,
  SearchFallback,
  SortKey,
  SortOrder,
  TrackSummary,
} from '../shared/types.js';
import { regionKey } from '../shared/text.js';
import { currentSeriesAllowlist } from './allowlistState.js';
import { parseArtists, parseComposers } from './artists.js';
import { config } from './config.js';
import { isPlayableAudioExtension } from './audio.js';
import type { AlbumRow, TrackIndexRow } from './db.js';
import {
  indexMetaRows,
  readIndexMeta,
  SCHEMA_VERSION,
  type IndexMeta,
  type IndexWatermark,
} from './indexMeta.js';
import { resourceSnapshot, type BuildLogger } from './buildLog.js';
import { isRegionTag } from './regions.js';
import {
  albumKey,
  albumSourceKey,
  commonParentFolder,
  detectSeries,
  foldAlnum,
  foldSearch,
  genreKey,
  normalizeAlbumName,
  parentFolderPath,
  splitGenreLabels,
  type SeriesAllowlistEntry,
} from './search.js';
import {
  SEARCH_FIELD_COLUMNS,
  type SearchNode,
  type SearchTermNode,
} from './searchQuery.js';
import { queryPlan } from './searchPlan.js';
import {
  RankInvariantError,
  RankOverflowError,
  RankRebalanceLimitError,
  seedSparseRanks,
  SparseRankFamily,
  type RankChange,
  type RankKind,
  type SparseRankPlan,
} from './ranks.js';

export interface AlbumsQuery {
  q: string;
  sort: SortKey;
  order: SortOrder;
  /** Random-sort seed; ignored by the other sort fields. */
  seed: number;
  offset: number;
  limit: number;
}

export interface AlbumsResult {
  total: number;
  albums: AlbumSummary[];
  libraryVersion: number;
  fallback?: SearchFallback;
}

export interface ArtistsQuery {
  q: string;
  offset: number;
  limit: number;
}

export interface ArtistsResult {
  total: number;
  artists: ArtistFacet[];
  libraryVersion: number;
  fallback?: SearchFallback;
}

export interface TracksQuery {
  q: string;
  sort: SortKey;
  order: SortOrder;
  /** Random-sort seed; ignored by the other sort fields. */
  seed: number;
  offset: number;
  limit: number;
}

/** Test/site overrides for build-time series detection and metadata. */
export interface BuildOptions {
  seriesAllowlist?: readonly (string | SeriesAllowlistEntry)[];
  seriesDenylist?: readonly string[];
  /**
   * Fingerprint of the PostgreSQL snapshot this build came from. Stored in
   * `meta` so the next start can decide whether the index is still current.
   */
  fingerprint?: string;
  /** Signature of the code/configuration that produced the build. */
  buildSignature?: string;
  /** Source watermark for incremental mdate/id change capture. */
  watermark?: IndexWatermark;
  /** Optional JSONL build logger. */
  logger?: BuildLogger;
}

export interface TracksResult {
  total: number;
  tracks: TrackSummary[];
  libraryVersion: number;
  fallback?: SearchFallback;
}

/** Collation used by the legacy in-memory index for all user-visible sorts. */
const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

/**
 * Deterministic 32-bit rank for a random sort. The same (id, seed) always
 * produces the same rank, so OFFSET pagination and Play all refills are
 * stable. MySQL/JS-safe integer arithmetic throughout.
 */
function seededRank(id: number, seed: number): number {
  let value = (id ^ seed) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/** Register the random-sort SQL function on a fresh connection. */
function registerRandomRank(db: DatabaseSync): void {
  db.function(
    'random_rank',
    { deterministic: true },
    (id, seed) => seededRank(Number(id), Number(seed)),
  );
}

const SCHEMA_SQL = `
  PRAGMA journal_mode = MEMORY;
  PRAGMA synchronous = OFF;
  PRAGMA temp_store = MEMORY;
  PRAGMA foreign_keys = ON;

  CREATE TABLE albums (
    id          INTEGER PRIMARY KEY,
    key         TEXT NOT NULL UNIQUE,
    album       TEXT NOT NULL,
    title_key   TEXT NOT NULL,
    artist      TEXT NOT NULL,
    year        INTEGER,
    track_count INTEGER NOT NULL,
    duration    INTEGER NOT NULL,
    latest      TEXT,
    cover_path  TEXT,
    folder_path TEXT,
    -- 1 when every track is under a TRACKS_FOLDERS prefix; such albums
    -- keep their metadata for the Tracks view but are hidden from the Albums
    -- view and its facets.
    track_only    INTEGER NOT NULL,
    search_text TEXT NOT NULL,
    search_album TEXT NOT NULL,
    search_artist TEXT NOT NULL,
    search_albumartist TEXT NOT NULL,
    search_composer TEXT NOT NULL,
    album_rank  INTEGER NOT NULL,
    artist_rank INTEGER NOT NULL,
    key_rank    INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE album_artists (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    artist   TEXT NOT NULL,
    artist_key TEXT NOT NULL,
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE album_sources (
    album_id   INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    source_key TEXT NOT NULL,
    cover_path TEXT NOT NULL,
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE album_comments (
    album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    comment  TEXT NOT NULL,
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE series (
    key         TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    name_rank   INTEGER NOT NULL,
    album_count INTEGER NOT NULL,
    track_count INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE album_series (
    album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL,
    serie_key TEXT NOT NULL REFERENCES series(key),
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE genres (
    key         TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    name_rank   INTEGER NOT NULL,
    album_count INTEGER NOT NULL,
    track_count INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE album_genres (
    album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL,
    genre_key TEXT NOT NULL REFERENCES genres(key),
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE regions (
    key         TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    name_rank   INTEGER NOT NULL,
    album_count INTEGER NOT NULL,
    track_count INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE album_regions (
    album_id   INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    region_key TEXT NOT NULL REFERENCES regions(key),
    PRIMARY KEY (album_id, position)
  ) STRICT;

  CREATE TABLE tracks (
    id              INTEGER PRIMARY KEY,
    album_id        INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    title_key       TEXT NOT NULL,
    artist          TEXT,
    composer        TEXT,
    year            INTEGER,
    disc            INTEGER,
    track           INTEGER,
    duration        INTEGER,
    playable        INTEGER NOT NULL,
    date            TEXT,
    genre_names     TEXT NOT NULL,
    region_names    TEXT NOT NULL,
    genre_keys      TEXT NOT NULL,
    region_keys     TEXT NOT NULL,
    track_series_names TEXT NOT NULL,
    track_series_keys  TEXT NOT NULL,
    search_title    TEXT NOT NULL,
    search_artist   TEXT NOT NULL,
    search_album    TEXT NOT NULL,
    search_composer TEXT NOT NULL,
    artist_rank     INTEGER NOT NULL,
    album_rank      INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE track_artists (
    track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    artist_key TEXT NOT NULL,
    PRIMARY KEY (track_id, position)
  ) STRICT;

  CREATE TABLE track_composers (
    track_id     INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    composer_key TEXT NOT NULL,
    PRIMARY KEY (track_id, position)
  ) STRICT;

  CREATE INDEX tracks_artist_order
    ON tracks(artist_rank, album_rank, disc, track, id);
  CREATE INDEX tracks_album_order
    ON tracks(album_rank, disc, track, id);
  -- The (date IS NULL)/(year IS NULL) expression sorts missing metadata last
  -- in both directions while keeping deep OFFSET pagination index-backed.
  CREATE INDEX tracks_date_order
    ON tracks((date IS NULL), date DESC, album_rank, disc, track, id);
  CREATE INDEX tracks_year_order
    ON tracks((year IS NULL), year DESC, album_rank, disc, track, id);
  CREATE INDEX tracks_artist_desc
    ON tracks(artist_rank DESC, album_rank, disc, track, id);
  CREATE INDEX tracks_album_desc
    ON tracks(album_rank DESC, disc, track, id);
  CREATE INDEX tracks_date_asc
    ON tracks((date IS NULL), date ASC, album_rank, disc, track, id);
  CREATE INDEX tracks_year_asc
    ON tracks((year IS NULL), year ASC, album_rank, disc, track, id);
  CREATE INDEX tracks_by_album ON tracks(album_id);
  CREATE INDEX tracks_title_key ON tracks(title_key);

  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;

  CREATE TABLE rank_groups (
    kind     TEXT NOT NULL,
    fold_key TEXT NOT NULL,
    rank     INTEGER NOT NULL,
    PRIMARY KEY (kind, fold_key)
  ) STRICT;

  CREATE INDEX rank_groups_by_rank
    ON rank_groups(kind, rank);
  CREATE INDEX album_artists_by_key
    ON album_artists(artist_key, album_id);
  CREATE INDEX album_sources_by_key
    ON album_sources(album_id, source_key);
  CREATE INDEX albums_title_key ON albums(title_key);
  CREATE INDEX track_artists_by_key
    ON track_artists(artist_key, track_id);
  CREATE INDEX track_composers_by_key
    ON track_composers(composer_key, track_id);
  CREATE INDEX albums_artist_order
    ON albums(artist_rank, album_rank, key_rank);
  CREATE INDEX albums_album_order
    ON albums(album_rank, artist_rank, key_rank);
  CREATE INDEX albums_year_order
    ON albums((year IS NULL), year DESC, album_rank, artist_rank);
  CREATE INDEX albums_latest_order
    ON albums((latest IS NULL), latest DESC, album_rank, artist_rank);
  CREATE INDEX albums_artist_desc
    ON albums(artist_rank DESC, album_rank, key_rank);
  CREATE INDEX albums_album_desc
    ON albums(album_rank DESC, artist_rank, key_rank);
  CREATE INDEX albums_year_asc
    ON albums((year IS NULL), year ASC, album_rank, artist_rank);
  CREATE INDEX albums_latest_asc
    ON albums((latest IS NULL), latest ASC, album_rank, artist_rank);
  CREATE INDEX album_genres_by_genre
    ON album_genres(genre_key, album_id);
  CREATE INDEX album_regions_by_region
    ON album_regions(region_key, album_id);
  CREATE INDEX album_series_by_serie
    ON album_series(serie_key, album_id);
  -- Track search resolves album title/series terms by album_id.
  CREATE INDEX album_genres_by_album
    ON album_genres(album_id, genre_key);
  CREATE INDEX album_regions_by_album
    ON album_regions(album_id, region_key);
  CREATE INDEX album_series_by_album
    ON album_series(album_id, serie_key);

  -- The trigram tokenizer gives FTS5 substring semantics, which is what the
  -- original index did with String.includes(). unicode61 would only match
  -- whole words or prefixes. Search text is already folded by foldAlnum().
  CREATE VIRTUAL TABLE album_search USING fts5(
    search_text,
    search_album,
    search_artist,
    search_albumartist,
    search_composer,
    content = 'albums',
    content_rowid = 'id',
    tokenize = 'trigram'
  );

  CREATE VIRTUAL TABLE track_search USING fts5(
    search_title,
    search_artist,
    search_album,
    search_composer,
    content = 'tracks',
    content_rowid = 'id',
    tokenize = 'trigram'
  );
`;

/**
 * Created after the bulk load so the initial insert does not pay the FTS
 * trigger cost; the index is populated with a single 'rebuild' command.
 */
const TRIGGER_SQL = `
  CREATE TRIGGER albums_ai AFTER INSERT ON albums BEGIN
    INSERT INTO album_search(
      rowid, search_text, search_album, search_artist, search_albumartist,
      search_composer
    ) VALUES (
      new.id, new.search_text, new.search_album, new.search_artist,
      new.search_albumartist, new.search_composer
    );
  END;

  CREATE TRIGGER albums_ad AFTER DELETE ON albums BEGIN
    INSERT INTO album_search(
      album_search, rowid, search_text, search_album, search_artist,
      search_albumartist, search_composer
    ) VALUES (
      'delete', old.id, old.search_text, old.search_album, old.search_artist,
      old.search_albumartist, old.search_composer
    );
  END;

  CREATE TRIGGER albums_au AFTER UPDATE OF
    search_text, search_album, search_artist, search_albumartist,
    search_composer
  ON albums BEGIN
    INSERT INTO album_search(
      album_search, rowid, search_text, search_album, search_artist,
      search_albumartist, search_composer
    ) VALUES (
      'delete', old.id, old.search_text, old.search_album, old.search_artist,
      old.search_albumartist, old.search_composer
    );
    INSERT INTO album_search(
      rowid, search_text, search_album, search_artist, search_albumartist,
      search_composer
    ) VALUES (
      new.id, new.search_text, new.search_album, new.search_artist,
      new.search_albumartist, new.search_composer
    );
  END;

  CREATE TRIGGER tracks_ai AFTER INSERT ON tracks BEGIN
    INSERT INTO track_search(
      rowid, search_title, search_artist, search_album, search_composer
    ) VALUES (
      new.id, new.search_title, new.search_artist, new.search_album,
      new.search_composer
    );
  END;

  CREATE TRIGGER tracks_ad AFTER DELETE ON tracks BEGIN
    INSERT INTO track_search(
      track_search, rowid, search_title, search_artist, search_album,
      search_composer
    ) VALUES (
      'delete', old.id, old.search_title, old.search_artist,
      old.search_album, old.search_composer
    );
  END;

  CREATE TRIGGER tracks_au AFTER UPDATE OF
    search_title, search_artist, search_album, search_composer
  ON tracks BEGIN
    INSERT INTO track_search(
      track_search, rowid, search_title, search_artist, search_album,
      search_composer
    ) VALUES (
      'delete', old.id, old.search_title, old.search_artist,
      old.search_album, old.search_composer
    );
    INSERT INTO track_search(
      rowid, search_title, search_artist, search_album, search_composer
    ) VALUES (
      new.id, new.search_title, new.search_artist, new.search_album,
      new.search_composer
    );
  END;
`;

/** SQL direction for a sort order. */
function sortDirection(order: SortOrder): 'ASC' | 'DESC' {
  return order === 'asc' ? 'ASC' : 'DESC';
}

interface OrderClause {
  sql: string;
  /** Bound values for placeholders in `sql`, in positional order. */
  params: number[];
}

/**
 * Album listing order. Missing dates/years always sort last; the remaining
 * terms are stable tie-breakers and match an index for deep pagination.
 * Random order is a stable seeded hash so OFFSET pages never overlap.
 */
function albumOrderBy(
  sort: SortKey,
  order: SortOrder,
  seed: number,
): OrderClause {
  if (sort === 'random') {
    return { sql: 'random_rank(a.id, ?) ASC, a.id ASC', params: [seed] };
  }
  const direction = sortDirection(order);
  switch (sort) {
    case 'added':
      return {
        sql: `(a.latest IS NULL) ASC, a.latest ${direction}, a.album_rank ASC, a.artist_rank ASC`,
        params: [],
      };
    case 'released':
      return {
        sql: `(a.year IS NULL) ASC, a.year ${direction}, a.album_rank ASC, a.artist_rank ASC`,
        params: [],
      };
    case 'artist':
      return {
        sql: `a.artist_rank ${direction}, a.album_rank ASC, a.key_rank ASC`,
        params: [],
      };
    case 'album':
      return {
        sql: `a.album_rank ${direction}, a.artist_rank ASC, a.key_rank ASC`,
        params: [],
      };
  }
}

function trackOrderBy(
  sort: SortKey,
  order: SortOrder,
  seed: number,
): OrderClause {
  if (sort === 'random') {
    return { sql: 'random_rank(t.id, ?) ASC, t.id ASC', params: [seed] };
  }
  const direction = sortDirection(order);
  switch (sort) {
    case 'added':
      return {
        sql: `(t.date IS NULL) ASC, t.date ${direction}, t.album_rank ASC, t.disc ASC NULLS LAST, t.track ASC NULLS LAST, t.id ASC`,
        params: [],
      };
    case 'released':
      return {
        sql: `(t.year IS NULL) ASC, t.year ${direction}, t.album_rank ASC, t.disc ASC NULLS LAST, t.track ASC NULLS LAST, t.id ASC`,
        params: [],
      };
    case 'artist':
      return {
        sql: `t.artist_rank ${direction}, t.album_rank ASC, t.disc ASC NULLS LAST, t.track ASC NULLS LAST, t.id ASC`,
        params: [],
      };
    case 'album':
      return {
        sql: `t.album_rank ${direction}, t.disc ASC NULLS LAST, t.track ASC NULLS LAST, t.id ASC`,
        params: [],
      };
  }
}

/**
 * Albums-mode playback flattens matching albums into their tracks. Albums keep
 * the normal album sort order, and each album's tracks keep disc/track order.
 */
function albumTrackOrderBy(
  sort: SortKey,
  order: SortOrder,
  seed: number,
): OrderClause {
  const tracks =
    't.disc ASC NULLS LAST, t.track ASC NULLS LAST, t.id ASC';
  const key = 'a.key_rank ASC';
  if (sort === 'random') {
    return {
      sql: `random_rank(a.id, ?) ASC, a.id ASC, ${tracks}`,
      params: [seed],
    };
  }
  const direction = sortDirection(order);
  switch (sort) {
    case 'added':
      return {
        sql: `(a.latest IS NULL) ASC, a.latest ${direction}, a.album_rank ASC, a.artist_rank ASC, ${key}, ${tracks}`,
        params: [],
      };
    case 'released':
      return {
        sql: `(a.year IS NULL) ASC, a.year ${direction}, a.album_rank ASC, a.artist_rank ASC, ${key}, ${tracks}`,
        params: [],
      };
    case 'artist':
      return {
        sql: `a.artist_rank ${direction}, a.album_rank ASC, ${key}, ${tracks}`,
        params: [],
      };
    case 'album':
      return {
        sql: `a.album_rank ${direction}, a.artist_rank ASC, ${key}, ${tracks}`,
        params: [],
      };
  }
}

/** Album fields shared by the listing and the single-album lookup. */
const ALBUM_SUMMARY_COLUMNS = `
  a.key, a.album, a.artist, a.year, a.track_count, a.duration,
  a.latest,
  (SELECT json_group_array(artist) FROM (
     SELECT aa.artist AS artist
       FROM album_artists aa
      WHERE aa.album_id = a.id
      ORDER BY aa.position
   )) AS artists,
  (SELECT json_group_array(name) FROM (
     SELECT g.name AS name
       FROM album_genres ag
       JOIN genres g ON g.key = ag.genre_key
      WHERE ag.album_id = a.id
      ORDER BY ag.position
   )) AS genres,
  (SELECT json_group_array(name) FROM (
     SELECT r.name AS name
       FROM album_regions ar
       JOIN regions r ON r.key = ar.region_key
      WHERE ar.album_id = a.id
      ORDER BY ar.position
   )) AS regions,
  (SELECT json_group_array(name) FROM (
     SELECT s.name AS name
       FROM album_series ase
       JOIN series s ON s.key = ase.serie_key
      WHERE ase.album_id = a.id
      ORDER BY ase.position
   )) AS series,
  (SELECT json_group_array(comment) FROM (
     SELECT ac.comment AS comment
       FROM album_comments ac
      WHERE ac.album_id = a.id
      ORDER BY ac.position
   )) AS comments
`;

interface AlbumAccumulator {
  key: string;
  album: string;
  artist: string;
  sourceAlbums: Set<string>;
  sourcePaths: Map<string, string>;
  trackArtists: Set<string>;
  composers: Set<string>;
  comments: Set<string>;
  genreKeys: Set<string>;
  regionKeys: Set<string>;
  year: number | null;
  trackCount: number;
  duration: number;
  latest: string | null;
  /** True while every raw title merged here consists only of loose tracks. */
  noAlbum: boolean;
}

interface DbAlbumRow {
  key: string;
  album: string;
  artist: string;
  year: number | null;
  track_count: number;
  duration: number;
  latest: string | null;
  artists: string;
  genres: string;
  regions: string;
  series: string;
  comments: string;
}

interface DbTrackRow {
  id: number;
  title: string;
  artist: string;
  composer: string | null;
  album_artist: string;
  year: number | null;
  disc: number | null;
  track: number | null;
  duration: number | null;
  playable: number;
  album_key: string;
  album: string;
  genre_names: string;
  region_names: string;
  track_series_names: string;
}

/** A facet value's folded display name, used for bare-term tag matching. */
interface SearchName {
  key: string;
  search: string;
}

function mapAlbumRow(row: DbAlbumRow): AlbumSummary {
  return {
    key: row.key,
    album: row.album,
    artist: row.artist,
    artists: parseStringArray(row.artists),
    year: row.year,
    trackCount: row.track_count,
    duration: row.duration,
    latest: row.latest,
    genres: parseStringArray(row.genres),
    regions: parseStringArray(row.regions),
    series: parseStringArray(row.series),
    comments: parseStringArray(row.comments),
  };
}

function mapTrackSummaryRow(row: DbTrackRow): TrackSummary {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    artists: parseArtists(row.artist),
    composer: row.composer,
    composers: parseComposers(row.composer),
    albumArtist: row.album_artist,
    albumKey: row.album_key,
    album: row.album,
    year: row.year,
    track: row.track,
    disc: row.disc,
    duration: row.duration,
    playable: row.playable === 1,
    genres: parseStringArray(row.genre_names),
    regions: parseStringArray(row.region_names),
    series: parseStringArray(row.track_series_names),
  };
}

interface AlbumFilter {
  withSql: string;
  whereSql: string;
  params: Array<string | number>;
}

/**
 * Album-mode search filter shared by the album listing and album-mode
 * playback flattening. Keeping one implementation makes Play all use exactly
 * the same result set as the visible album results.
 */
function buildAlbumFilterFromAst(searchAst: SearchNode | null): AlbumFilter {
  // Loose-track collections keep their album metadata for the Tracks view,
  // but they never surface as albums or album-mode playback.
  const where: string[] = ['a.track_only = 0'];
  const params: Array<string | number> = [];

  const ctes: string[] = [];
  const cteParams: string[] = [];

  const termSql = (term: SearchTermNode): string => {
    // Genre/region are categorical: match the tag table exactly rather than
    // using the substring FTS columns, so facet counts and query totals agree.
    if (term.field === 'genre' || term.field === 'region') {
      const key =
        term.field === 'genre'
          ? genreKey(term.value)
          : regionKey(term.value);
      if (!key || CONTROL_CHARS.test(key)) return '0';

      const table =
        term.field === 'genre' ? 'album_genres' : 'album_regions';
      const column =
        term.field === 'genre' ? 'genre_key' : 'region_key';
      params.push(key);
      return `EXISTS (
        SELECT 1 FROM ${table} tag
         WHERE tag.album_id = a.id AND tag.${column} = ?
      )`;
    }

    if (term.field === 'serie') {
      const key = seriesKey(term.value);
      if (!key || CONTROL_CHARS.test(key)) return '0';
      params.push(key);
      return `EXISTS (
        SELECT 1 FROM album_series ase
         WHERE ase.album_id = a.id AND ase.serie_key = ?
      )`;
    }

    if (term.wholeField) {
      switch (term.field) {
        case 'all':
          return albumAllWholeFieldSql(params, term.value);
        case 'albumartist':
          return containmentSql(
            params,
            'a.id',
            ALBUM_ARTIST_ENTITIES,
            queryArtistKeys(term.value),
          );
        case 'artist':
          return albumArtistTermSql(params, queryArtistKeys(term.value));
        case 'composer':
          return albumComposerTermSql(params, queryComposerKeys(term.value));
        case 'track': {
          const key = normalizedValue(term.value);
          if (!key) return '0';
          params.push(key);
          return `EXISTS (
            SELECT 1 FROM tracks tr
             WHERE tr.album_id = a.id AND tr.title_key = ?
          )`;
        }
        case 'album': {
          const key = normalizedValue(term.value);
          if (!key) return '0';
          params.push(key);
          return 'a.title_key = ?';
        }
        default:
          return '0';
      }
    }

    // `track:` matches albums that contain a matching track title. The
    // track index is separate, so this uses its own FTS materialization.
    if (term.field === 'track') {
      const phrase = foldAlnum(term.value).trim();
      if (!phrase || CONTROL_CHARS.test(phrase)) return '0';
      const matchText = term.fullWord ? ` ${phrase} ` : phrase;
      if ([...phrase].length >= 3) {
        const name = `track_term_${ctes.length}`;
        ctes.push(
          `${name} AS MATERIALIZED (
             SELECT rowid FROM track_search
              WHERE track_search MATCH ?
           )`,
        );
        cteParams.push(`search_title : ${ftsPhrase(matchText)}`);
        return `EXISTS (
          SELECT 1 FROM tracks tr
            JOIN ${name} ON ${name}.rowid = tr.id
           WHERE tr.album_id = a.id
        )`;
      }
      params.push(matchText);
      return `EXISTS (
        SELECT 1 FROM tracks tr
         WHERE tr.album_id = a.id AND instr(tr.search_title, ?) > 0
      )`;
    }

    const phrase = foldAlnum(term.value).trim();
    if (!phrase || CONTROL_CHARS.test(phrase)) return '0';
    const matchText = term.fullWord ? ` ${phrase} ` : phrase;

    const column = SEARCH_FIELD_COLUMNS[term.field];
    if (!column) return '0';
    if ([...phrase].length >= 3) {
      const name = `search_term_${ctes.length}`;
      ctes.push(
        `${name} AS MATERIALIZED (
           SELECT rowid FROM album_search
            WHERE album_search MATCH ?
         )`,
      );
      cteParams.push(`${column} : ${ftsPhrase(matchText)}`);
      return `EXISTS (SELECT 1 FROM ${name} WHERE ${name}.rowid = a.id)`;
    }

    // Trigram indexes only phrases of three or more characters; shorter
    // phrases fall back to an exact substring scan of the folded column.
    params.push(matchText);
    return `instr(a.${column}, ?) > 0`;
  };

  const nodeSql = (node: SearchNode): string => {
    switch (node.kind) {
      case 'term':
        return termSql(node);
      case 'and':
        return `(${nodeSql(node.left)} AND ${nodeSql(node.right)})`;
      case 'or':
        return `(${nodeSql(node.left)} OR ${nodeSql(node.right)})`;
      case 'not':
        // SQL NOT of a NULL comparison stays NULL, which WHERE treats as
        // false. Treat unknown as non-matching before negating so a negated
        // field still includes rows whose column is NULL.
        return `NOT (COALESCE(${nodeSql(node.expr)}, 0))`;
    }
  };

  if (searchAst) where.push(nodeSql(searchAst));

  return {
    withSql: ctes.length > 0 ? `WITH ${ctes.join(', ')} ` : '',
    whereSql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
    params: [...cteParams, ...params],
  };
}

function buildAlbumFilter(q: string): AlbumFilter {
  return buildAlbumFilterFromAst(queryPlan(q).exactAst);
}

function loadSearchNames(
  db: DatabaseSync,
  table: 'genres' | 'regions' | 'series',
): SearchName[] {
  const rows = db.prepare(`SELECT key, name FROM ${table}`).all();
  return rows.map((row) => ({
    key: String(row.key),
    search: foldAlnum(String(row.name)),
  }));
}

/** Raw album title, with blank/null collapsed to the unknown-album placeholder. */
function sourceAlbumTitle(raw: string | null): string {
  return raw === null || raw.trim() === '' ? '(Unknown Album)' : raw;
}

/** Visible track artist: the track artist, falling back to the album artist. */
function effectiveTrackArtist(row: TrackIndexRow): string {
  const artist = row.artist?.trim() ?? '';
  return artist.length > 0 ? artist : row.album_artist;
}

/** Album key a source track row maps to, matching the full build. */
export function incrementalTrackAlbumKey(row: TrackIndexRow): string {
  const sourceAlbum = sourceAlbumTitle(row.source_album);
  const albumTitle =
    sourceAlbum === '(Unknown Album)'
      ? '(Unknown Album)'
      : normalizeAlbumName(sourceAlbum);
  return albumKey(albumTitle, row.album_artist);
}

/** Thrown when an incremental update cannot be applied safely. */
export class IncrementalFallbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncrementalFallbackError';
  }
}

export interface IncrementalSourceData {
  affectedKeys: string[];
  albums: AlbumRow[];
  tracks: TrackIndexRow[];
  version: number;
  fingerprint: string;
  buildSignature: string;
  watermark: IndexWatermark;
}

export interface TrackLocation {
  albumKey: string;
  album: string;
  artist: string;
}

export interface AlbumKeyInfo {
  existing: Set<string>;
  targets: Array<{ artist: string; title: string }>;
}

/** Increment a sparse facet count while loading the index. */
function incrementCount(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

/** Folded, whitespace-normalised identity for a series display name. */
function seriesKey(name: string): string {
  return foldSearch(name).replace(/\s+/g, ' ').trim();
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function chunks<T>(items: readonly T[], size = 400): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

/** Remove a file-backed index; `:memory:` databases have nothing to delete. */
function removeDatabaseFile(databasePath: string): void {
  if (databasePath === ':memory:') return;
  try {
    fs.rmSync(databasePath, { force: true });
  } catch (error) {
    console.warn(`[library] could not delete index file ${databasePath}:`, error);
  }
}

function splitGenres(raw: string | null): Array<{ key: string; name: string }> {
  const byKey = new Map<string, string>();
  for (const name of splitGenreLabels(raw)) {
    const key = genreKey(name);
    if (!byKey.has(key)) byKey.set(key, name);
  }
  return [...byKey].map(([key, name]) => ({ key, name }));
}

/**
 * Assign dense facet ranks in the same order as Intl.Collator; album/track
 * sort ranks use the sparse families in ranks.ts. Values that compare
 * equal after `normalize` (by default case/accent-insensitive collation, and
 * for names also punctuation-insensitive) get the same rank, so SQL can use
 * the next column as the tie-breaker just like the old comparator did.
 */
function rankValues(
  values: Iterable<string>,
  normalize: (value: string) => string = (value) => value,
): Map<string, number> {
  const sorted = [...new Set(values)]
    .map((value) => ({ value, key: normalize(value) }))
    .sort(
      (left, right) =>
        collator.compare(left.key, right.key) ||
        (left.value < right.value ? -1 : left.value > right.value ? 1 : 0),
    );
  const ranks = new Map<string, number>();
  let rank = -1;
  let previousKey: string | null = null;

  for (const entry of sorted) {
    if (
      previousKey === null ||
      collator.compare(previousKey, entry.key) !== 0
    ) {
      rank += 1;
    }
    ranks.set(entry.value, rank);
    previousKey = entry.key;
  }

  return ranks;
}

/** Collator order with a code-unit tie-break, so the output is deterministic. */
function compareComments(left: string, right: string): number {
  return (
    collator.compare(left, right) ||
    (left < right ? -1 : left > right ? 1 : 0)
  );
}

function parseStringArray(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}


/** JSON-quote a token as an FTS5 phrase, escaping embedded double quotes. */
function ftsPhrase(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

/**
 * Surround non-empty folded search text with spaces. The trigram index then
 * contains boundary trigrams, allowing `=word` / `=phrase` whole-word matches
 * by querying an FTS phrase with the same surrounding spaces.
 */
function padSearchColumn(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 0 ? ` ${trimmed} ` : '';
}

/**
 * NUL and other control characters cannot be bound into an FTS5 query safely.
 * No real metadata contains them, so treat such a token as matching nothing
 * rather than returning a 500.
 */
// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Normalized lookup keys for parsed artist or composer names. */
function personKeys(names: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const name of names) {
    const key = foldAlnum(name).trim();
    if (key) keys.add(key);
  }
  return [...keys];
}

function queryPersonKeys(names: readonly string[]): string[] {
  const keys = personKeys(names);
  return keys.some((key) => CONTROL_CHARS.test(key)) ? [] : keys;
}

function queryArtistKeys(value: string): string[] {
  return queryPersonKeys(parseArtists(value));
}

function queryComposerKeys(value: string): string[] {
  return queryPersonKeys(parseComposers(value));
}

function cachedParseArtists(
  cache: Map<string, string[]>,
  value: string,
): string[] {
  const cached = cache.get(value);
  if (cached) return cached;
  const names = parseArtists(value);
  cache.set(value, names);
  return names;
}

function cachedTrackArtistKeys(
  cache: Map<string, string[]>,
  value: string | null,
): string[] {
  if (value === null || value.trim() === '') return [];
  const cached = cache.get(value);
  if (cached) return cached;
  const keys = personKeys(parseArtists(value));
  cache.set(value, keys);
  return keys;
}

function cachedComposerKeys(
  cache: Map<string, string[]>,
  value: string | null,
): string[] {
  if (value === null || value.trim() === '') return [];
  const cached = cache.get(value);
  if (cached) return cached;
  const keys = personKeys(parseComposers(value));
  cache.set(value, keys);
  return keys;
}

function normalizedValue(value: string): string {
  const normalized = foldAlnum(value).trim();
  return !normalized || CONTROL_CHARS.test(normalized) ? '' : normalized;
}

function safeTagKey(key: string): string {
  return !key || CONTROL_CHARS.test(key) ? '' : key;
}

const ALBUM_ARTIST_ENTITIES = {
  table: 'album_artists',
  ownerColumn: 'album_id',
  keyColumn: 'artist_key',
} as const;
const TRACK_ARTIST_ENTITIES = {
  table: 'track_artists',
  ownerColumn: 'track_id',
  keyColumn: 'artist_key',
} as const;
const TRACK_COMPOSER_ENTITIES = {
  table: 'track_composers',
  ownerColumn: 'track_id',
  keyColumn: 'composer_key',
} as const;

/**
 * SQL predicate: every key is present in one owner's parsed-entity rows.
 * `ownerExpr` is the SQL expression naming the album id or track id.
 */
function containmentSql(
  params: Array<string | number>,
  ownerExpr: string,
  source: {
    table: string;
    ownerColumn: string;
    keyColumn: string;
  },
  keys: readonly string[],
): string {
  if (keys.length === 0) return '0';
  const placeholders = keys.map(() => '?').join(', ');
  params.push(...keys, keys.length);
  return `EXISTS (
    SELECT 1 FROM ${source.table} ent
     WHERE ent.${source.ownerColumn} = ${ownerExpr}
       AND ent.${source.keyColumn} IN (${placeholders})
     GROUP BY ent.${source.ownerColumn}
    HAVING COUNT(DISTINCT ent.${source.keyColumn}) = ?
  )`;
}

/** Album artist credit or one track's effective artist credit contains keys. */
function albumArtistTermSql(
  params: Array<string | number>,
  keys: readonly string[],
): string {
  if (keys.length === 0) return '0';
  const albumCredit = containmentSql(
    params,
    'a.id',
    ALBUM_ARTIST_ENTITIES,
    keys,
  );
  const trackCredit = containmentSql(
    params,
    'tr.id',
    TRACK_ARTIST_ENTITIES,
    keys,
  );
  return `(${albumCredit} OR EXISTS (
    SELECT 1 FROM tracks tr
     WHERE tr.album_id = a.id
       AND COALESCE(trim(tr.artist), '') <> ''
       AND ${trackCredit}
  ))`;
}

/** Any one track's composer tag contains all parsed composer keys. */
function albumComposerTermSql(
  params: Array<string | number>,
  keys: readonly string[],
): string {
  if (keys.length === 0) return '0';
  const trackCredit = containmentSql(
    params,
    'tr.id',
    TRACK_COMPOSER_ENTITIES,
    keys,
  );
  return `EXISTS (
    SELECT 1 FROM tracks tr
     WHERE tr.album_id = a.id
       AND ${trackCredit}
  )`;
}

/**
 * `all:==` in Albums mode: any single indexed album or track value matches
 * using that field's own equality rule.
 */
function albumAllWholeFieldSql(
  params: Array<string | number>,
  value: string,
): string {
  const branches: string[] = [];
  const exact = normalizedValue(value);
  if (exact) {
    params.push(exact);
    branches.push('a.title_key = ?');
    params.push(exact);
    branches.push(`EXISTS (
      SELECT 1 FROM tracks tr
       WHERE tr.album_id = a.id AND tr.title_key = ?
    )`);
  }
  const artistKeys = queryArtistKeys(value);
  if (artistKeys.length > 0) {
    branches.push(albumArtistTermSql(params, artistKeys));
  }
  const composerKeys = queryComposerKeys(value);
  if (composerKeys.length > 0) {
    branches.push(albumComposerTermSql(params, composerKeys));
  }
  const genre = safeTagKey(genreKey(value));
  if (genre) {
    params.push(genre);
    branches.push(`EXISTS (
      SELECT 1 FROM album_genres tag
       WHERE tag.album_id = a.id AND tag.genre_key = ?
    )`);
  }
  const region = safeTagKey(regionKey(value));
  if (region) {
    params.push(region);
    branches.push(`EXISTS (
      SELECT 1 FROM album_regions tag
       WHERE tag.album_id = a.id AND tag.region_key = ?
    )`);
  }
  const serie = safeTagKey(seriesKey(value));
  if (serie) {
    params.push(serie);
    branches.push(`EXISTS (
      SELECT 1 FROM album_series tag
       WHERE tag.album_id = a.id AND tag.serie_key = ?
    )`);
  }
  return branches.length > 0 ? `(${branches.join(' OR ')})` : '0';
}

/**
 * `all:==` in Tracks mode: any single indexed track/album value matches using
 * that field's own equality rule.
 */
function trackAllWholeFieldSql(
  params: Array<string | number>,
  value: string,
): string {
  const branches: string[] = [];
  const exact = normalizedValue(value);
  if (exact) {
    params.push(exact);
    branches.push('t.title_key = ?');
    params.push(exact);
    branches.push(`EXISTS (
      SELECT 1 FROM albums a
       WHERE a.id = t.album_id AND a.title_key = ?
    )`);
  }
  const artistKeys = queryArtistKeys(value);
  if (artistKeys.length > 0) {
    const trackCredit = containmentSql(
      params,
      't.id',
      TRACK_ARTIST_ENTITIES,
      artistKeys,
    );
    branches.push(
      `(COALESCE(trim(t.artist), '') <> '' AND ${trackCredit})`,
    );
    branches.push(
      containmentSql(params, 't.album_id', ALBUM_ARTIST_ENTITIES, artistKeys),
    );
  }
  const composerKeys = queryComposerKeys(value);
  if (composerKeys.length > 0) {
    branches.push(
      containmentSql(params, 't.id', TRACK_COMPOSER_ENTITIES, composerKeys),
    );
  }
  const genre = safeTagKey(genreKey(value));
  if (genre) {
    params.push(genre);
    branches.push(`EXISTS (
      SELECT 1 FROM json_each(t.genre_keys) tag WHERE tag.value = ?
    )`);
  }
  const region = safeTagKey(regionKey(value));
  if (region) {
    params.push(region);
    branches.push(`EXISTS (
      SELECT 1 FROM json_each(t.region_keys) tag WHERE tag.value = ?
    )`);
  }
  const serie = safeTagKey(seriesKey(value));
  if (serie) {
    params.push(serie, serie);
    branches.push(`(
      EXISTS (
        SELECT 1 FROM album_series ase
         WHERE ase.album_id = t.album_id AND ase.serie_key = ?
      )
      OR EXISTS (
        SELECT 1 FROM json_each(t.track_series_keys) tag
         WHERE tag.value = ?
      )
    )`);
  }
  return branches.length > 0 ? `(${branches.join(' OR ')})` : '0';
}

async function accumulateAlbums(
  rows: AlbumRow[],
): Promise<{
  accumulators: Map<string, AlbumAccumulator>;
  genreDisplayNames: Map<string, string>;
  regionDisplayNames: Map<string, string>;
}> {
  const accumulators = new Map<string, AlbumAccumulator>();
  const genreDisplayNames = new Map<string, string>();
  const regionDisplayNames = new Map<string, string>();

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row) continue;

    const rawAlbum = row.album;
    const album =
      rawAlbum === null || rawAlbum.trim() === ''
        ? '(Unknown Album)'
        : normalizeAlbumName(rawAlbum);
    const key = albumKey(album, row.artist);

    let acc = accumulators.get(key);
    if (!acc) {
      acc = {
        key,
        album,
        artist: row.artist,
        sourceAlbums: new Set(),
        sourcePaths: new Map(),
        trackArtists: new Set(),
        composers: new Set(),
        comments: new Set(),
        genreKeys: new Set(),
        regionKeys: new Set(),
        year: null,
        trackCount: 0,
        duration: 0,
        latest: null,
        noAlbum: row.track_only === true,
      };
      accumulators.set(key, acc);
    }
    // An album merged from several raw titles stays visible when any one of
    // them has a track outside a loose folder.
    if (row.track_only !== true) acc.noAlbum = false;

    if (rawAlbum !== null) acc.sourceAlbums.add(rawAlbum);
    acc.sourcePaths.set(rawAlbum ?? album, row.cover_path);
    for (const trackArtist of row.track_artists ?? []) {
      const name = trackArtist.trim();
      if (name) acc.trackArtists.add(name);
    }
    for (const composer of row.composers ?? []) {
      const name = composer.trim();
      if (name) acc.composers.add(name);
    }
    for (const comment of row.comments ?? []) {
      const text = comment.trim();
      if (text) acc.comments.add(text);
    }
    acc.trackCount += row.track_count;
    acc.duration += row.duration;
    if (row.year !== null && (acc.year === null || row.year < acc.year)) {
      acc.year = row.year;
    }
    if (row.latest !== null && (acc.latest === null || row.latest > acc.latest)) {
      acc.latest = row.latest;
    }
    for (const tag of splitGenres(row.genres)) {
      if (isRegionTag(tag.name)) {
        const key = regionKey(tag.name);
        acc.regionKeys.add(key);
        if (!regionDisplayNames.has(key)) {
          regionDisplayNames.set(key, tag.name);
        }
      } else {
        acc.genreKeys.add(tag.key);
        if (!genreDisplayNames.has(tag.key)) {
          genreDisplayNames.set(tag.key, tag.name);
        }
      }
    }

    if (index % 4096 === 0) await yieldToEventLoop();
  }

  return { accumulators, genreDisplayNames, regionDisplayNames };
}

/**
 * A SQLite database containing the album and track index.
 *
 * The database is built off to the side and only published by Library after
 * it is complete, so requests continue to use the previous version while a
 * rebuild runs. It lives at the caller-provided path (normally a file under
 * INDEX_DB_DIR) or in memory when the path is `:memory:`.
 */
export class SqliteIndex {
  albumCount: number;
  trackCount: number;
  version: number;
  databaseBytes: number;
  fingerprint: string;
  buildSignature: string;
  /** When the build that produced this database finished. */
  refreshedAt: Date;
  lastMdate: string;
  maxId: number;

  /** Folded facet display names, used by bare-term matching in track mode. */
  private genreSearchNames: SearchName[];
  private regionSearchNames: SearchName[];
  private seriesSearchNames: SearchName[];
  private closed = false;

  private constructor(
    private readonly db: DatabaseSync,
    albumCount: number,
    trackCount: number,
    version: number,
    databaseBytes: number,
    fingerprint: string,
    buildSignature: string,
    builtAt: string,
    lastMdate: string,
    maxId: number,
  ) {
    this.albumCount = albumCount;
    this.trackCount = trackCount;
    this.version = version;
    this.databaseBytes = databaseBytes;
    this.fingerprint = fingerprint;
    this.buildSignature = buildSignature;
    this.refreshedAt = new Date(builtAt);
    this.lastMdate = lastMdate;
    this.maxId = maxId;
    this.genreSearchNames = loadSearchNames(db, 'genres');
    this.regionSearchNames = loadSearchNames(db, 'regions');
    this.seriesSearchNames = loadSearchNames(db, 'series');
  }

  private reloadSearchNames(): void {
    this.genreSearchNames = loadSearchNames(this.db, 'genres');
    this.regionSearchNames = loadSearchNames(this.db, 'regions');
    this.seriesSearchNames = loadSearchNames(this.db, 'series');
  }

  static async build(
    rows: AlbumRow[],
    trackRows: TrackIndexRow[],
    version: number,
    databasePath = ':memory:',
    options: BuildOptions = {},
  ): Promise<SqliteIndex> {
    const log = options.logger;
    const buildStarted = performance.now();
    const defaultMaxId =
      options.watermark?.maxId ??
      trackRows.reduce((max, row) => Math.max(max, row.id), 0);
    log?.event('sqlite.build', 'start', {
      albumRows: rows.length,
      trackRows: trackRows.length,
      storage: databasePath === ':memory:' ? 'memory' : 'file',
      ...resourceSnapshot(),
    });

    const aggregateEnd = log?.time('sqlite.aggregate_albums', {
      rows: rows.length,
    });
    const { accumulators, genreDisplayNames, regionDisplayNames } =
      await accumulateAlbums(rows);
    aggregateEnd?.({
      albums: accumulators.size,
      genres: genreDisplayNames.size,
      regions: regionDisplayNames.size,
      ...resourceSnapshot(),
    });
    // Library does not need the raw rows after parsing. Releasing them here
    // keeps the peak heap closer to the size of the SQLite database.
    rows.length = 0;

    const albumNames: string[] = [];
    const artistNames: string[] = [];
    const keyValues: string[] = [];
    let albumTrackTotal = 0;
    let visibleAlbumCount = 0;
    for (const acc of accumulators.values()) {
      albumNames.push(acc.album);
      artistNames.push(acc.artist);
      keyValues.push(acc.key);
      albumTrackTotal += acc.trackCount;
      if (!acc.noAlbum) visibleAlbumCount += 1;
    }
    // The status album count is the Albums-view total; loose-track albums
    // stay in the index but are not surfaced there.
    const albumCount = visibleAlbumCount;

    // Track sorts use the visible artist (track artist, falling back to the
    // album artist), so rank that value separately from the album artists.
    const trackArtistNames = trackRows.map((row) => effectiveTrackArtist(row));

    const rankAlbumsEnd = log?.time('sqlite.rank_albums', {
      values: albumNames.length,
    });
    const albumRanks = seedSparseRanks('album', albumNames);
    rankAlbumsEnd?.();

    const rankArtistsEnd = log?.time('sqlite.rank_artists', {
      values: artistNames.length,
    });
    const artistRanks = seedSparseRanks('album_artist', artistNames);
    rankArtistsEnd?.();

    const keysEnd = log?.time('sqlite.rank_keys', {
      values: keyValues.length,
    });
    const keyRanks = seedSparseRanks('album_key', keyValues);
    keysEnd?.();

    const genreRanksEnd = log?.time('sqlite.rank_genres', {
      values: genreDisplayNames.size,
    });
    const genreRanks = rankValues(genreDisplayNames.values());
    genreRanksEnd?.();

    const regionRanksEnd = log?.time('sqlite.rank_regions', {
      values: regionDisplayNames.size,
    });
    const regionRanks = rankValues(regionDisplayNames.values());
    regionRanksEnd?.();

    const trackArtistsEnd = log?.time('sqlite.rank_track_artists', {
      values: trackArtistNames.length,
    });
    const trackArtistRanks = seedSparseRanks(
      'track_artist',
      trackArtistNames,
    );
    trackArtistsEnd?.();
    albumNames.length = 0;
    artistNames.length = 0;
    keyValues.length = 0;
    trackArtistNames.length = 0;

    const openEnd = log?.time('sqlite.open', { storage: databasePath === ':memory:' ? 'memory' : 'file' });
    const db = new DatabaseSync(databasePath);
    registerRandomRank(db);
    openEnd?.();
    try {
      const schemaEnd = log?.time('sqlite.schema');
      db.exec(SCHEMA_SQL);
      db.exec('BEGIN');
      schemaEnd?.();
      const currentDatabaseBytes = (): number => {
        const pages = Number(
          db.prepare('PRAGMA page_count').get()?.page_count ?? 0,
        );
        const size = Number(
          db.prepare('PRAGMA page_size').get()?.page_size ?? 0,
        );
        return pages * size;
      };

      const insertMeta = db.prepare(
        'INSERT INTO meta(key, value) VALUES (?, ?)',
      );
      const insertRankGroup = db.prepare(
        'INSERT INTO rank_groups(kind, fold_key, rank) VALUES (?, ?, ?)',
      );
      const rankGroupsEnd = log?.time('sqlite.rank_groups');
      let rankGroupRows = 0;
      for (const seed of [
        albumRanks,
        artistRanks,
        keyRanks,
        trackArtistRanks,
      ]) {
        for (const row of seed.rows) {
          insertRankGroup.run(row.kind, row.foldKey, row.rank);
          rankGroupRows += 1;
        }
      }
      rankGroupsEnd?.({ rows: rankGroupRows });
      const insertGenre = db.prepare(
        'INSERT INTO genres(key, name, name_rank, album_count, track_count) VALUES (?, ?, ?, ?, ?)',
      );
      const insertRegion = db.prepare(
        'INSERT INTO regions(key, name, name_rank, album_count, track_count) VALUES (?, ?, ?, ?, ?)',
      );
      const insertSerie = db.prepare(
        'INSERT INTO series(key, name, name_rank, album_count, track_count) VALUES (?, ?, ?, ?, ?)',
      );
      const insertAlbum = db.prepare(`
        INSERT INTO albums(
          key, album, title_key, artist, year, track_count, duration, latest,
          cover_path, folder_path, track_only, search_text, search_album,
          search_artist, search_albumartist, search_composer, album_rank,
          artist_rank, key_rank
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertTrack = db.prepare(`
        INSERT INTO tracks(
          id, album_id, title, title_key, artist, composer,
          year, disc, track, duration, playable, date,
          genre_names, region_names, genre_keys, region_keys,
          track_series_names, track_series_keys,
          search_title, search_artist, search_album,
          search_composer, artist_rank, album_rank
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertAlbumArtist = db.prepare(
        'INSERT INTO album_artists(album_id, position, artist, artist_key) VALUES (?, ?, ?, ?)',
      );
      const insertAlbumSource = db.prepare(
        'INSERT INTO album_sources(album_id, position, source_key, cover_path) VALUES (?, ?, ?, ?)',
      );
      const insertTrackArtist = db.prepare(
        'INSERT INTO track_artists(track_id, position, artist_key) VALUES (?, ?, ?)',
      );
      const insertTrackComposer = db.prepare(
        'INSERT INTO track_composers(track_id, position, composer_key) VALUES (?, ?, ?)',
      );
      const insertAlbumComment = db.prepare(
        'INSERT INTO album_comments(album_id, position, comment) VALUES (?, ?, ?)',
      );
      const insertAlbumSerie = db.prepare(
        'INSERT INTO album_series(album_id, position, serie_key) VALUES (?, ?, ?)',
      );
      const insertAlbumGenre = db.prepare(
        'INSERT INTO album_genres(album_id, position, genre_key) VALUES (?, ?, ?)',
      );
      const insertAlbumRegion = db.prepare(
        'INSERT INTO album_regions(album_id, position, region_key) VALUES (?, ?, ?)',
      );

      // Counts are filled in after the album and track rows are loaded.
      for (const [key, name] of genreDisplayNames) {
        insertGenre.run(key, name, genreRanks.get(name) ?? 0, 0, 0);
      }
      for (const [key, name] of regionDisplayNames) {
        insertRegion.run(key, name, regionRanks.get(name) ?? 0, 0, 0);
      }

      const seriesByKey = new Map<string, string[]>();
      const seriesDisplayNames = new Map<string, string>();
      for (const [key, acc] of accumulators) {
        const values = detectSeries(
          acc.album,
          options.seriesAllowlist ?? currentSeriesAllowlist(),
          options.seriesDenylist ?? config.seriesDenylist,
        );
        if (values.length === 0) continue;
        seriesByKey.set(key, values);
        for (const value of values) {
          const key = seriesKey(value);
          if (!seriesDisplayNames.has(key)) {
            seriesDisplayNames.set(key, value);
          }
        }
      }
      // Track-only folder series exist without an album. Register their
      // display names now so the series table is complete before album rows
      // (which reference it) are inserted; their album_count stays zero.
      for (const row of trackRows) {
        for (const name of row.track_series ?? []) {
          const key = seriesKey(name);
          if (key && !seriesDisplayNames.has(key)) {
            seriesDisplayNames.set(
              key,
              name.trim().replace(/\s+/g, ' '),
            );
          }
        }
      }
      const seriesRanks = rankValues(seriesDisplayNames.values());
      for (const [key, name] of seriesDisplayNames) {
        insertSerie.run(key, name, seriesRanks.get(name) ?? 0, 0, 0);
      }

      // Both counts are precomputed during the bulk load: album_count for the
      // Albums view, track_count for the Tracks view. Only visible albums feed
      // album_count; every indexed track feeds track_count.
      const genreAlbumCounts = new Map<string, number>();
      const regionAlbumCounts = new Map<string, number>();
      const seriesAlbumCounts = new Map<string, number>();
      const genreTrackCounts = new Map<string, number>();
      const regionTrackCounts = new Map<string, number>();
      const seriesTrackCounts = new Map<string, number>();
      /** Folded series keys per album id, for the track-level series counts. */
      const seriesKeysByAlbumId = new Map<number, string[]>();

      // Track rows need the album ids and album ranks assigned during the
      // album insert. The map is small (one entry per album).
      const albumMetaByKey = new Map<string, { id: number; rank: number }>();

      const insertAlbumsEnd = log?.time('sqlite.insert_albums', {
        rows: accumulators.size,
      });
      const artistParseCache = new Map<string, string[]>();
      const trackArtistKeyCache = new Map<string, string[]>();
      const composerKeyCache = new Map<string, string[]>();
      let inserted = 0;
      for (const [key, acc] of accumulators) {
        const artists = cachedParseArtists(artistParseCache, acc.artist);
        const displayArtists = artists.length > 0 ? artists : [acc.artist];
        const albumArtistRows: Array<{ name: string; key: string }> = [];
        const seenArtistKeys = new Set<string>();
        for (const artist of displayArtists) {
          const key = foldAlnum(artist).trim();
          if (!key || seenArtistKeys.has(key)) continue;
          seenArtistKeys.add(key);
          albumArtistRows.push({ name: artist, key });
        }
        // Natural order keeps "CD2" before "CD10" in the dialog.
        const sourceAlbums = [...acc.sourceAlbums].sort((a, b) =>
          collator.compare(a, b),
        );
        // Prefer the unsuffixed source's cover, then the first title naturally.
        const coverPath =
          acc.sourcePaths.get(acc.album) ??
          (sourceAlbums[0] ? acc.sourcePaths.get(sourceAlbums[0]) : undefined) ??
          null;
        const sourceEntries = [...acc.sourcePaths.entries()].sort(
          ([left], [right]) =>
            collator.compare(left, right) ||
            (left < right ? -1 : left > right ? 1 : 0),
        );
        const folderPath =
          commonParentFolder(sourceEntries.map(([, path]) => path)) ??
          (coverPath ? parentFolderPath(coverPath) : null);
        const trackArtists = [...acc.trackArtists];
        const composers = [...acc.composers];
        const comments = [...acc.comments].sort(compareComments);
        const series = seriesByKey.get(key) ?? [];
        const serieKeys = series.map(seriesKey);
        const genreKeys = [...acc.genreKeys];
        const regionKeys = [...acc.regionKeys];
        // Album facet counts ignore loose-track collections; track facet
        // counts are accumulated below for every track.
        if (!acc.noAlbum) {
          for (const genreKey of genreKeys) {
            incrementCount(genreAlbumCounts, genreKey);
          }
          for (const regionKey of regionKeys) {
            incrementCount(regionAlbumCounts, regionKey);
          }
          for (const serieKey of serieKeys) {
            incrementCount(seriesAlbumCounts, serieKey);
          }
        }
        const genreNames = genreKeys.map(
          (genre) => genreDisplayNames.get(genre) ?? genre,
        );
        const regionNames = regionKeys.map(
          (region) => regionDisplayNames.get(region) ?? region,
        );
        // Include tags, source titles, track artists, composers, and series.
        const searchText = padSearchColumn(
          foldAlnum(
            [
              acc.album,
              acc.artist,
              ...displayArtists,
              ...sourceAlbums,
              ...trackArtists,
              ...composers,
              ...series,
              ...genreNames,
              ...regionNames,
            ].join(' '),
          ),
        );
        const searchAlbum = padSearchColumn(
          foldAlnum([acc.album, ...sourceAlbums].join(' ')),
        );
        const searchArtist = padSearchColumn(
          foldAlnum([acc.artist, ...displayArtists, ...trackArtists].join(' ')),
        );
        const searchAlbumArtist = padSearchColumn(
          foldAlnum(displayArtists.join(' ')),
        );
        const searchComposer = padSearchColumn(
          foldAlnum(composers.join(' ')),
        );
        const albumRank = albumRanks.rankOf(acc.album);

        const result = insertAlbum.run(
          acc.key,
          acc.album,
          foldAlnum(acc.album).trim(),
          acc.artist,
          acc.year,
          acc.trackCount,
          acc.duration,
          acc.latest,
          coverPath,
          folderPath,
          acc.noAlbum ? 1 : 0,
          searchText,
          searchAlbum,
          searchArtist,
          searchAlbumArtist,
          searchComposer,
          albumRank,
          artistRanks.rankOf(acc.artist),
          keyRanks.rankOf(key),
        );
        const albumId = Number(result.lastInsertRowid);
        albumMetaByKey.set(key, { id: albumId, rank: albumRank });
        if (serieKeys.length > 0) {
          seriesKeysByAlbumId.set(albumId, serieKeys);
        }
        for (let position = 0; position < sourceEntries.length; position += 1) {
          const entry = sourceEntries[position];
          if (!entry) continue;
          insertAlbumSource.run(
            albumId,
            position,
            albumSourceKey(entry[0]),
            entry[1],
          );
        }

        for (let position = 0; position < albumArtistRows.length; position += 1) {
          const albumArtist = albumArtistRows[position];
          if (!albumArtist) continue;
          insertAlbumArtist.run(
            albumId,
            position,
            albumArtist.name,
            albumArtist.key,
          );
        }
        for (let position = 0; position < comments.length; position += 1) {
          insertAlbumComment.run(albumId, position, comments[position] ?? '');
        }
        for (let position = 0; position < serieKeys.length; position += 1) {
          insertAlbumSerie.run(
            albumId,
            position,
            serieKeys[position] ?? '',
          );
        }
        for (let position = 0; position < genreKeys.length; position += 1) {
          insertAlbumGenre.run(albumId, position, genreKeys[position] ?? '');
        }
        for (let position = 0; position < regionKeys.length; position += 1) {
          insertAlbumRegion.run(albumId, position, regionKeys[position] ?? '');
        }

        // Drop each accumulator as soon as it has been written so the heap
        // does not hold the whole parsed library alongside the database.
        accumulators.delete(key);
        if (inserted % 512 === 0) await yieldToEventLoop();
        inserted += 1;
        if (inserted % 5000 === 0) {
          log?.event('sqlite.insert_albums', 'progress', {
            rows: inserted,
            ...resourceSnapshot(),
          });
        }
      }
      insertAlbumsEnd?.({ rows: inserted, ...resourceSnapshot() });

      const insertTracksEnd = log?.time('sqlite.insert_tracks', {
        rows: trackRows.length,
      });
      let indexedTracks = 0;
      let unmappedTracks = 0;
      for (let index = 0; index < trackRows.length; index += 1) {
        const row = trackRows[index];
        if (!row) continue;

        const sourceAlbum = sourceAlbumTitle(row.source_album);
        const albumTitle =
          sourceAlbum === '(Unknown Album)'
            ? '(Unknown Album)'
            : normalizeAlbumName(sourceAlbum);
        const albumMeta = albumMetaByKey.get(
          albumKey(albumTitle, row.album_artist),
        );
        if (!albumMeta) {
          unmappedTracks += 1;
          continue;
        }

        const visibleArtist = effectiveTrackArtist(row);
        const searchArtist = padSearchColumn(
          foldAlnum(
            [row.artist?.trim() ?? '', row.album_artist.trim()]
              .filter(Boolean)
              .join(' '),
          ),
        );
        // Per-track tags drive the row pills and the genre/region filters.
        // Album series stay album-level; TRACKS_FOLDERS can add a track-only
        // series to individual tracks.
        const trackGenreKeys = new Set<string>();
        const trackRegionKeys = new Set<string>();
        for (const tag of splitGenres(row.genre)) {
          if (isRegionTag(tag.name)) trackRegionKeys.add(regionKey(tag.name));
          else trackGenreKeys.add(tag.key);
        }
        const genreNames = [...trackGenreKeys].map(
          (key) => genreDisplayNames.get(key) ?? key,
        );
        const regionNames = [...trackRegionKeys].map(
          (key) => regionDisplayNames.get(key) ?? key,
        );
        const trackSerieNames = (row.track_series ?? [])
          .map((name) => name.trim().replace(/\s+/g, ' '))
          .filter(Boolean);
        const trackSerieKeys = trackSerieNames.map(seriesKey).filter(Boolean);

        for (const genreKey of trackGenreKeys) {
          incrementCount(genreTrackCounts, genreKey);
        }
        for (const regionKey of trackRegionKeys) {
          incrementCount(regionTrackCounts, regionKey);
        }
        // Count each series once per track, even when the folder series and
        // an album series share the same name.
        const trackSeriesKeys = new Set(
          seriesKeysByAlbumId.get(albumMeta.id) ?? [],
        );
        for (const serieKey of trackSerieKeys) trackSeriesKeys.add(serieKey);
        for (const serieKey of trackSeriesKeys) {
          incrementCount(seriesTrackCounts, serieKey);
        }

        insertTrack.run(
          row.id,
          albumMeta.id,
          row.title,
          foldAlnum(row.title).trim(),
          row.artist,
          row.composer ?? null,
          row.year,
          row.disc,
          row.track,
          row.duration,
          isPlayableAudioExtension(row.format) ? 1 : 0,
          row.date,
          JSON.stringify(genreNames),
          JSON.stringify(regionNames),
          JSON.stringify([...trackGenreKeys]),
          JSON.stringify([...trackRegionKeys]),
          JSON.stringify(trackSerieNames),
          JSON.stringify(trackSerieKeys),
          padSearchColumn(foldAlnum(row.title)),
          searchArtist,
          padSearchColumn(foldAlnum([albumTitle, sourceAlbum].join(' '))),
          padSearchColumn(foldAlnum(row.composer?.trim() ?? '')),
          trackArtistRanks.rankOf(visibleArtist),
          albumMeta.rank,
        );
        cachedTrackArtistKeys(trackArtistKeyCache, row.artist).forEach((artistKey, position) => {
          insertTrackArtist.run(row.id, position, artistKey);
        });
        cachedComposerKeys(composerKeyCache, row.composer ?? null).forEach((composerKey, position) => {
          insertTrackComposer.run(row.id, position, composerKey);
        });
        indexedTracks += 1;
        if (index % 4096 === 0) await yieldToEventLoop();
        if (indexedTracks % 50000 === 0) {
          log?.event('sqlite.insert_tracks', 'progress', {
            rows: indexedTracks,
            processed: index + 1,
            ...resourceSnapshot(),
          });
        }
      }
      insertTracksEnd?.({
        rows: indexedTracks,
        unmapped: unmappedTracks,
        ...resourceSnapshot(),
      });
      trackRows.length = 0;

      if (unmappedTracks > 0) {
        console.warn(
          `[library] ${unmappedTracks} track rows did not map to an album`,
        );
      }
      if (indexedTracks !== albumTrackTotal) {
        console.warn(
          `[library] indexed ${indexedTracks} tracks but albums report ${albumTrackTotal}`,
        );
      }

      // Both sides of each facet now have their counts; the rows were inserted
      // before the albums because the mapping tables reference them.
      const facetCountsEnd = log?.time('sqlite.facet_counts');
      const updateGenre = db.prepare(
        'UPDATE genres SET album_count = ?, track_count = ? WHERE key = ?',
      );
      for (const key of genreDisplayNames.keys()) {
        updateGenre.run(
          genreAlbumCounts.get(key) ?? 0,
          genreTrackCounts.get(key) ?? 0,
          key,
        );
      }
      const updateRegion = db.prepare(
        'UPDATE regions SET album_count = ?, track_count = ? WHERE key = ?',
      );
      for (const key of regionDisplayNames.keys()) {
        updateRegion.run(
          regionAlbumCounts.get(key) ?? 0,
          regionTrackCounts.get(key) ?? 0,
          key,
        );
      }
      const updateSerie = db.prepare(
        'UPDATE series SET album_count = ?, track_count = ? WHERE key = ?',
      );
      for (const key of seriesDisplayNames.keys()) {
        updateSerie.run(
          seriesAlbumCounts.get(key) ?? 0,
          seriesTrackCounts.get(key) ?? 0,
          key,
        );
      }
      facetCountsEnd?.({
        genres: genreDisplayNames.size,
        regions: regionDisplayNames.size,
        series: seriesDisplayNames.size,
      });

      const meta: IndexMeta = {
        schemaVersion: SCHEMA_VERSION,
        buildSignature: options.buildSignature ?? '',
        fingerprint: options.fingerprint ?? '',
        version,
        albumCount,
        trackCount: indexedTracks,
        builtAt: new Date().toISOString(),
        lastMdate: options.watermark?.lastMdate ?? '',
        maxId: defaultMaxId,
      };
      for (const [key, value] of indexMetaRows(meta)) {
        insertMeta.run(key, value);
      }
      insertMeta.run('region_count', String(regionDisplayNames.size));

      const triggerEnd = log?.time('sqlite.triggers');
      db.exec(TRIGGER_SQL);
      triggerEnd?.();

      const albumFtsEnd = log?.time('sqlite.fts_album', {
        dbBytes: currentDatabaseBytes(),
      });
      db.exec(`INSERT INTO album_search(album_search) VALUES ('rebuild')`);
      albumFtsEnd?.({ dbBytes: currentDatabaseBytes() });

      const trackFtsEnd = log?.time('sqlite.fts_track', {
        dbBytes: currentDatabaseBytes(),
      });
      db.exec(`INSERT INTO track_search(track_search) VALUES ('rebuild')`);
      trackFtsEnd?.({ dbBytes: currentDatabaseBytes() });

      const commitEnd = log?.time('sqlite.commit');
      db.exec('COMMIT');
      commitEnd?.();
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      const optimizeEnd = log?.time('sqlite.optimize');
      db.exec('PRAGMA optimize');
      optimizeEnd?.();

      const pageCount = Number(
        db.prepare('PRAGMA page_count').get()?.page_count ?? 0,
      );
      const pageSize = Number(
        db.prepare('PRAGMA page_size').get()?.page_size ?? 0,
      );
      const databaseBytes =
        databasePath === ':memory:'
          ? pageCount * pageSize
          : fs.statSync(databasePath).size;
      log?.event('sqlite.build', 'end', {
        durationMs: Math.round(performance.now() - buildStarted),
        albums: albumCount,
        tracks: indexedTracks,
        pageCount,
        pageSize,
        databaseBytes,
        ...resourceSnapshot(),
      });

      return new SqliteIndex(
        db,
        albumCount,
        indexedTracks,
        version,
        databaseBytes,
        meta.fingerprint,
        meta.buildSignature,
        meta.builtAt,
        meta.lastMdate,
        meta.maxId,
      );
    } catch (error) {
      log?.event('sqlite.build', 'error', {
        durationMs: Math.round(performance.now() - buildStarted),
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        ...resourceSnapshot(),
      });
      try {
        db.exec('ROLLBACK');
      } catch {
        // The transaction may not have started.
      }
      db.close();
      removeDatabaseFile(databasePath);
      throw error;
    }
  }

  get incrementalWatermark(): IndexWatermark {
    return { lastMdate: this.lastMdate, maxId: this.maxId };
  }

  /** Album key and display metadata for existing indexed track ids. */
  trackLocations(ids: number[]): Map<number, TrackLocation> {
    const result = new Map<number, TrackLocation>();
    const baseSql = `SELECT t.id, a.key AS album_key, a.album, a.artist
         FROM tracks t
         JOIN albums a ON a.id = t.album_id
        WHERE t.id IN (`;
    for (const group of chunks([...new Set(ids)])) {
      if (group.length === 0) continue;
      const placeholders = group.map(() => '?').join(',');
      const rows = this.db
        .prepare(`${baseSql}${placeholders})`)
        .all(...group) as Array<{
        id: number;
        album_key: string;
        album: string;
        artist: string;
      }>;
      for (const row of rows) {
        result.set(Number(row.id), {
          albumKey: String(row.album_key),
          album: String(row.album),
          artist: String(row.artist),
        });
      }
    }
    return result;
  }

  /** All indexed track ids (used for delete reconciliation). */
  allTrackIds(): number[] {
    const rows = this.db.prepare('SELECT id FROM tracks ORDER BY id').all() as Array<{
      id: number;
    }>;
    return rows.map((row) => Number(row.id));
  }

  /**
   * Existing album keys plus the normalized display-title/artist targets used
   * to re-query the affected source rows from PostgreSQL.
   */
  albumKeyInfo(keys: string[]): AlbumKeyInfo {
    const existing = new Set<string>();
    const targets = new Map<string, { artist: string; title: string }>();
    const placeholders = chunks([...new Set(keys)]);
    for (const group of placeholders) {
      if (group.length === 0) continue;
      const sql = `SELECT a.key, a.album, a.artist
         FROM albums a
        WHERE a.key IN (${group.map(() => '?').join(',')})`;
      const rows = this.db.prepare(sql).all(...group) as Array<{
        key: string;
        album: string;
        artist: string;
      }>;
      for (const row of rows) {
        existing.add(String(row.key));
        const artist = String(row.artist);
        const title = String(row.album);
        targets.set(`${artist}\u0000${title}`, { artist, title });
      }
    }
    return {
      existing,
      targets: [...targets.values()],
    };
  }

  /**
   * Apply an incremental update in place. Callers must use a transaction-safe
   * copy (the file-backed path publishes a modified copy atomically). Any
   * unsupported change throws IncrementalFallbackError after rolling back.
   */
  async applyIncremental(data: IncrementalSourceData): Promise<void> {
    const affectedKeys = [...new Set(data.affectedKeys)];
    const db = this.db;

    if (affectedKeys.length === 0) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const builtAt = new Date().toISOString();
        const upsert = db.prepare(
          `INSERT INTO meta(key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        );
        upsert.run('fingerprint', data.fingerprint);
        upsert.run('version', String(data.version));
        upsert.run('built_at', builtAt);
        upsert.run('last_mdate', data.watermark.lastMdate);
        upsert.run('max_id', String(data.watermark.maxId));
        db.exec('COMMIT');
        this.version = data.version;
        this.fingerprint = data.fingerprint;
        this.refreshedAt = new Date(builtAt);
        this.lastMdate = data.watermark.lastMdate;
        this.maxId = data.watermark.maxId;
        this.databaseBytes = this.currentDatabaseBytes();
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Transaction may not have started.
        }
        throw error;
      }
      return;
    }

    const aggregate = await accumulateAlbums([...data.albums]);
    const { accumulators, genreDisplayNames, regionDisplayNames } = aggregate;
    const affectedKeySet = new Set(affectedKeys);
    for (const key of accumulators.keys()) {
      if (!affectedKeySet.has(key)) {
        throw new IncrementalFallbackError(
          'affected album source rows include an unexpected album',
        );
      }
    }

    const trackRowsByKey = new Map<string, TrackIndexRow[]>();
    for (const row of data.tracks) {
      const key = incrementalTrackAlbumKey(row);
      if (!accumulators.has(key)) {
        throw new IncrementalFallbackError(
          `track ${row.id} maps to an unexpected album`,
        );
      }
      const list = trackRowsByKey.get(key) ?? [];
      list.push(row);
      trackRowsByKey.set(key, list);
    }
    for (const [key, acc] of accumulators) {
      const rows = trackRowsByKey.get(key) ?? [];
      if (rows.length !== acc.trackCount) {
        throw new IncrementalFallbackError(
          `album ${key} has ${acc.trackCount} aggregate tracks but ${rows.length} source rows`,
        );
      }
    }

    db.exec('PRAGMA foreign_keys = ON');
    db.exec('BEGIN IMMEDIATE');
    try {
      const placeholders = affectedKeys.map(() => '?').join(',');
      const oldAlbumRows = db
        .prepare(
          `SELECT id, key, album, artist
             FROM albums WHERE key IN (${placeholders})`,
        )
        .all(...affectedKeys) as Array<{
        id: number;
        key: string;
        album: string;
        artist: string;
      }>;
      const oldAlbums = new Map(
        oldAlbumRows.map((row) => [
          String(row.key),
          {
            id: Number(row.id),
            album: String(row.album),
            artist: String(row.artist),
          },
        ]),
      );
      for (const key of affectedKeys) {
        if (!oldAlbums.has(key) && !accumulators.has(key)) {
          throw new IncrementalFallbackError(
            `affected album ${key} is neither present nor supplied`,
          );
        }
      }
      for (const [key, acc] of accumulators) {
        const old = oldAlbums.get(key);
        if (old && (old.album !== acc.album || old.artist !== acc.artist)) {
          throw new IncrementalFallbackError(
            `album identity changed for ${key}`,
          );
        }
      }

      const loadRankFamily = (kind: RankKind): SparseRankFamily => {
        const rows = db
          .prepare(
            'SELECT fold_key, rank FROM rank_groups WHERE kind = ? ORDER BY rank, fold_key',
          )
          .all(kind) as Array<{ fold_key: string; rank: number }>;
        return new SparseRankFamily(
          kind,
          rows.map((row) => ({
            foldKey: String(row.fold_key),
            rank: Number(row.rank),
          })),
        );
      };
      const albumRankFamily = loadRankFamily('album');
      const albumArtistRankFamily = loadRankFamily('album_artist');
      const albumKeyRankFamily = loadRankFamily('album_key');
      const trackArtistRankFamily = loadRankFamily('track_artist');

      for (const acc of accumulators.values()) {
        albumRankFamily.ensure(acc.album);
        albumArtistRankFamily.ensure(acc.artist);
        albumKeyRankFamily.ensure(acc.key);
      }
      for (const rows of trackRowsByKey.values()) {
        for (const row of rows) {
          trackArtistRankFamily.ensure(effectiveTrackArtist(row));
        }
      }

      const albumRankPlan = albumRankFamily.plan();
      const albumArtistRankPlan = albumArtistRankFamily.plan();
      const albumKeyRankPlan = albumKeyRankFamily.plan();
      const trackArtistRankPlan = trackArtistRankFamily.plan();

      // Delete affected albums and their tracks/mappings; FTS triggers fire.
      // Deleted albums have no accumulator, while updated/new albums are
      // reinserted below.
      const deleteTrack = db.prepare('DELETE FROM tracks WHERE album_id = ?');
      const deleteAlbum = db.prepare('DELETE FROM albums WHERE id = ?');
      for (const old of oldAlbums.values()) {
        deleteTrack.run(old.id);
        deleteAlbum.run(old.id);
      }

      const updateExistingRankColumn = (
        table: 'albums' | 'tracks',
        column: 'album_rank' | 'artist_rank' | 'key_rank',
        changes: RankChange[],
      ): void => {
        if (changes.length === 0) return;
        const cases = changes.map(() => 'WHEN ? THEN ?').join(' ');
        const oldPlaceholders = changes.map(() => '?').join(', ');
        db.prepare(
          `UPDATE ${table}
              SET ${column} = CASE ${column} ${cases} ELSE ${column} END
            WHERE ${column} IN (${oldPlaceholders})`,
        ).run(
          ...changes.flatMap((change) => [change.oldRank, change.newRank]),
          ...changes.map((change) => change.oldRank),
        );
      };
      updateExistingRankColumn(
        'albums',
        'album_rank',
        albumRankPlan.rankChanges,
      );
      updateExistingRankColumn(
        'tracks',
        'album_rank',
        albumRankPlan.rankChanges,
      );
      updateExistingRankColumn(
        'albums',
        'artist_rank',
        albumArtistRankPlan.rankChanges,
      );
      updateExistingRankColumn(
        'albums',
        'key_rank',
        albumKeyRankPlan.rankChanges,
      );
      updateExistingRankColumn(
        'tracks',
        'artist_rank',
        trackArtistRankPlan.rankChanges,
      );

      const updateRankGroup = db.prepare(
        'UPDATE rank_groups SET rank = ? WHERE kind = ? AND fold_key = ?',
      );
      const insertRankGroup = db.prepare(
        'INSERT INTO rank_groups(kind, fold_key, rank) VALUES (?, ?, ?)',
      );
      const persistRankPlan = (kind: RankKind, plan: SparseRankPlan): void => {
        for (const update of plan.rowUpdates) {
          updateRankGroup.run(update.rank, kind, update.foldKey);
        }
        for (const row of plan.newRows) {
          insertRankGroup.run(kind, row.foldKey, row.rank);
        }
      };
      persistRankPlan('album', albumRankPlan);
      persistRankPlan('album_artist', albumArtistRankPlan);
      persistRankPlan('album_key', albumKeyRankPlan);
      persistRankPlan('track_artist', trackArtistRankPlan);

      const loadFacetNames = (table: string): Map<string, string> => {
        const rows = db.prepare(`SELECT key, name FROM ${table}`).all() as Array<{
          key: string;
          name: string;
        }>;
        return new Map(rows.map((row) => [String(row.key), String(row.name)]));
      };
      const genreNames = loadFacetNames('genres');
      const regionNames = loadFacetNames('regions');
      const seriesNames = loadFacetNames('series');
      const insertGenreIfMissing = db.prepare(
        `INSERT OR IGNORE INTO genres(key, name, name_rank, album_count, track_count)
         VALUES (?, ?, 0, 0, 0)`,
      );
      const insertRegionIfMissing = db.prepare(
        `INSERT OR IGNORE INTO regions(key, name, name_rank, album_count, track_count)
         VALUES (?, ?, 0, 0, 0)`,
      );
      const insertSerieIfMissing = db.prepare(
        `INSERT OR IGNORE INTO series(key, name, name_rank, album_count, track_count)
         VALUES (?, ?, 0, 0, 0)`,
      );
      for (const [key, name] of genreDisplayNames) {
        if (!genreNames.has(key)) {
          genreNames.set(key, name);
          insertGenreIfMissing.run(key, name);
        }
      }
      for (const [key, name] of regionDisplayNames) {
        if (!regionNames.has(key)) {
          regionNames.set(key, name);
          insertRegionIfMissing.run(key, name);
        }
      }
      const seriesByKey = new Map<string, string[]>();
      for (const [key, acc] of accumulators) {
        const values = detectSeries(
          acc.album,
          currentSeriesAllowlist(),
          config.seriesDenylist,
        );
        seriesByKey.set(key, values);
        for (const value of values) {
          const key = seriesKey(value);
          if (!seriesNames.has(key)) {
            seriesNames.set(key, value);
            insertSerieIfMissing.run(key, value);
          }
        }
      }
      for (const rows of trackRowsByKey.values()) {
        for (const row of rows) {
          for (const raw of row.track_series ?? []) {
            const name = raw.trim().replace(/\s+/g, ' ');
            const key = seriesKey(name);
            if (key && !seriesNames.has(key)) {
              seriesNames.set(key, name);
              insertSerieIfMissing.run(key, name);
            }
          }
        }
      }

      const insertAlbum = db.prepare(`
        INSERT INTO albums(
          key, album, title_key, artist, year, track_count, duration, latest,
          cover_path, folder_path, track_only, search_text, search_album,
          search_artist, search_albumartist, search_composer, album_rank,
          artist_rank, key_rank
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertTrack = db.prepare(`
        INSERT INTO tracks(
          id, album_id, title, title_key, artist, composer,
          year, disc, track, duration, playable, date,
          genre_names, region_names, genre_keys, region_keys,
          track_series_names, track_series_keys,
          search_title, search_artist, search_album,
          search_composer, artist_rank, album_rank
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insertAlbumArtist = db.prepare(
        'INSERT INTO album_artists(album_id, position, artist, artist_key) VALUES (?, ?, ?, ?)',
      );
      const insertAlbumSource = db.prepare(
        'INSERT INTO album_sources(album_id, position, source_key, cover_path) VALUES (?, ?, ?, ?)',
      );
      const insertTrackArtist = db.prepare(
        'INSERT INTO track_artists(track_id, position, artist_key) VALUES (?, ?, ?)',
      );
      const insertTrackComposer = db.prepare(
        'INSERT INTO track_composers(track_id, position, composer_key) VALUES (?, ?, ?)',
      );
      const insertAlbumComment = db.prepare(
        'INSERT INTO album_comments(album_id, position, comment) VALUES (?, ?, ?)',
      );
      const insertAlbumSerie = db.prepare(
        'INSERT INTO album_series(album_id, position, serie_key) VALUES (?, ?, ?)',
      );
      const insertAlbumGenre = db.prepare(
        'INSERT INTO album_genres(album_id, position, genre_key) VALUES (?, ?, ?)',
      );
      const insertAlbumRegion = db.prepare(
        'INSERT INTO album_regions(album_id, position, region_key) VALUES (?, ?, ?)',
      );

      const artistParseCache = new Map<string, string[]>();
      const trackArtistKeyCache = new Map<string, string[]>();
      const composerKeyCache = new Map<string, string[]>();
      for (const [key, acc] of accumulators) {
        const albumRank = albumRankFamily.rankOf(acc.album);
        const artistRank = albumArtistRankFamily.rankOf(acc.artist);
        const keyRank = albumKeyRankFamily.rankOf(acc.key);
        if (
          albumRank === undefined ||
          artistRank === undefined ||
          keyRank === undefined
        ) {
          throw new IncrementalFallbackError(
            `missing sparse rank for album ${key}`,
          );
        }
        const artists = cachedParseArtists(artistParseCache, acc.artist);
        const displayArtists = artists.length > 0 ? artists : [acc.artist];
        const albumArtistRows: Array<{ name: string; key: string }> = [];
        const seenArtistKeys = new Set<string>();
        for (const artist of displayArtists) {
          const artistKey = foldAlnum(artist).trim();
          if (!artistKey || seenArtistKeys.has(artistKey)) continue;
          seenArtistKeys.add(artistKey);
          albumArtistRows.push({ name: artist, key: artistKey });
        }
        const sourceAlbums = [...acc.sourceAlbums].sort((a, b) =>
          collator.compare(a, b),
        );
        const coverPath =
          acc.sourcePaths.get(acc.album) ??
          (sourceAlbums[0]
            ? acc.sourcePaths.get(sourceAlbums[0])
            : undefined) ??
          null;
        const sourceEntries = [...acc.sourcePaths.entries()].sort(
          ([left], [right]) =>
            collator.compare(left, right) ||
            (left < right ? -1 : left > right ? 1 : 0),
        );
        const folderPath =
          commonParentFolder(sourceEntries.map(([, path]) => path)) ??
          (coverPath ? parentFolderPath(coverPath) : null);
        const trackArtists = [...acc.trackArtists];
        const composers = [...acc.composers];
        const comments = [...acc.comments].sort(compareComments);
        const series = seriesByKey.get(key) ?? [];
        const serieKeys = series.map(seriesKey);
        const genreKeys = [...acc.genreKeys];
        const regionKeys = [...acc.regionKeys];
        const albumGenreNames = genreKeys.map(
          (genre) => genreNames.get(genre) ?? genre,
        );
        const albumRegionNames = regionKeys.map(
          (region) => regionNames.get(region) ?? region,
        );
        const searchText = padSearchColumn(
          foldAlnum(
            [
              acc.album,
              acc.artist,
              ...displayArtists,
              ...sourceAlbums,
              ...trackArtists,
              ...composers,
              ...series,
              ...albumGenreNames,
              ...albumRegionNames,
            ].join(' '),
          ),
        );
        const searchAlbum = padSearchColumn(
          foldAlnum([acc.album, ...sourceAlbums].join(' ')),
        );
        const searchArtist = padSearchColumn(
          foldAlnum(
            [acc.artist, ...displayArtists, ...trackArtists].join(' '),
          ),
        );
        const searchAlbumArtist = padSearchColumn(
          foldAlnum(displayArtists.join(' ')),
        );
        const searchComposer = padSearchColumn(
          foldAlnum(composers.join(' ')),
        );
        const result = insertAlbum.run(
          acc.key,
          acc.album,
          foldAlnum(acc.album).trim(),
          acc.artist,
          acc.year,
          acc.trackCount,
          acc.duration,
          acc.latest,
          coverPath,
          folderPath,
          acc.noAlbum ? 1 : 0,
          searchText,
          searchAlbum,
          searchArtist,
          searchAlbumArtist,
          searchComposer,
          albumRank,
          artistRank,
          keyRank,
        );
        const albumId = Number(result.lastInsertRowid);
        for (let position = 0; position < sourceEntries.length; position += 1) {
          const entry = sourceEntries[position];
          if (!entry) continue;
          insertAlbumSource.run(
            albumId,
            position,
            albumSourceKey(entry[0]),
            entry[1],
          );
        }
        for (let position = 0; position < albumArtistRows.length; position += 1) {
          const row = albumArtistRows[position];
          if (row) insertAlbumArtist.run(albumId, position, row.name, row.key);
        }
        for (let position = 0; position < comments.length; position += 1) {
          insertAlbumComment.run(albumId, position, comments[position] ?? '');
        }
        for (let position = 0; position < serieKeys.length; position += 1) {
          insertAlbumSerie.run(albumId, position, serieKeys[position] ?? '');
        }
        for (let position = 0; position < genreKeys.length; position += 1) {
          insertAlbumGenre.run(albumId, position, genreKeys[position] ?? '');
        }
        for (let position = 0; position < regionKeys.length; position += 1) {
          insertAlbumRegion.run(
            albumId,
            position,
            regionKeys[position] ?? '',
          );
        }

        for (const row of trackRowsByKey.get(key) ?? []) {
          const sourceAlbum = sourceAlbumTitle(row.source_album);
          const visibleArtist = effectiveTrackArtist(row);
          const searchTrackArtist = padSearchColumn(
            foldAlnum(
              [row.artist?.trim() ?? '', row.album_artist.trim()]
                .filter(Boolean)
                .join(' '),
            ),
          );
          const trackGenreKeys = new Set<string>();
          const trackRegionKeys = new Set<string>();
          for (const tag of splitGenres(row.genre)) {
            if (isRegionTag(tag.name)) {
              trackRegionKeys.add(regionKey(tag.name));
            } else {
              trackGenreKeys.add(tag.key);
            }
          }
          const trackGenreNames = [...trackGenreKeys].map(
            (genre) => genreNames.get(genre) ?? genre,
          );
          const trackRegionNames = [...trackRegionKeys].map(
            (region) => regionNames.get(region) ?? region,
          );
          const trackSerieNames = (row.track_series ?? [])
            .map((name) => name.trim().replace(/\s+/g, ' '))
            .filter(Boolean);
          const trackSerieKeys = trackSerieNames
            .map(seriesKey)
            .filter(Boolean);
          insertTrack.run(
            row.id,
            albumId,
            row.title,
            foldAlnum(row.title).trim(),
            row.artist,
            row.composer ?? null,
            row.year,
            row.disc,
            row.track,
            row.duration,
            isPlayableAudioExtension(row.format) ? 1 : 0,
            row.date,
            JSON.stringify(trackGenreNames),
            JSON.stringify(trackRegionNames),
            JSON.stringify([...trackGenreKeys]),
            JSON.stringify([...trackRegionKeys]),
            JSON.stringify(trackSerieNames),
            JSON.stringify(trackSerieKeys),
            padSearchColumn(foldAlnum(row.title)),
            searchTrackArtist,
            padSearchColumn(foldAlnum([acc.album, sourceAlbum].join(' '))),
            padSearchColumn(foldAlnum(row.composer?.trim() ?? '')),
            trackArtistRankFamily.rankOf(visibleArtist) ?? 0,
            albumRank,
          );
          cachedTrackArtistKeys(trackArtistKeyCache, row.artist).forEach((artistKey, position) => {
            insertTrackArtist.run(row.id, position, artistKey);
          });
          cachedComposerKeys(composerKeyCache, row.composer ?? null).forEach((composerKey, position) => {
            insertTrackComposer.run(row.id, position, composerKey);
          });
        }
      }

      const recomputeFacet = (
        table: 'genres' | 'regions' | 'series',
        mapping: 'album_genres' | 'album_regions' | 'album_series',
        keyColumn: 'genre_key' | 'region_key' | 'serie_key',
        trackSQL: string,
      ): void => {
        const albumRows = db
          .prepare(
            `SELECT m.${keyColumn} AS key, COUNT(*) AS count
               FROM ${mapping} m
               JOIN albums a ON a.id = m.album_id
              WHERE a.track_only = 0
              GROUP BY m.${keyColumn}`,
          )
          .all() as Array<{ key: string; count: number }>;
        const trackRows = db.prepare(trackSQL).all() as Array<{
          key: string;
          count: number;
        }>;
        const albumCounts = new Map<string, number>();
        const trackCounts = new Map<string, number>();
        for (const row of albumRows) {
          albumCounts.set(String(row.key), Number(row.count));
        }
        for (const row of trackRows) {
          trackCounts.set(String(row.key), Number(row.count));
        }
        const existing = db
          .prepare(`SELECT key, name FROM ${table}`)
          .all() as Array<{ key: string; name: string }>;
        const deleteRow = db.prepare(`DELETE FROM ${table} WHERE key = ?`);
        const updateRow = db.prepare(
          `UPDATE ${table} SET album_count = ?, track_count = ? WHERE key = ?`,
        );
        for (const row of existing) {
          const key = String(row.key);
          const albumCount = albumCounts.get(key) ?? 0;
          const trackCount = trackCounts.get(key) ?? 0;
          if (albumCount === 0 && trackCount === 0) deleteRow.run(key);
          else updateRow.run(albumCount, trackCount, key);
        }
        const remaining = db
          .prepare(`SELECT key, name FROM ${table}`)
          .all() as Array<{ key: string; name: string }>;
        const ranks = rankValues(remaining.map((row) => String(row.name)));
        const updateRank = db.prepare(
          `UPDATE ${table} SET name_rank = ? WHERE key = ?`,
        );
        for (const row of remaining) {
          updateRank.run(ranks.get(String(row.name)) ?? 0, String(row.key));
        }
      };

      recomputeFacet(
        'genres',
        'album_genres',
        'genre_key',
        `SELECT j.value AS key, COUNT(*) AS count
           FROM tracks t, json_each(t.genre_keys) j
          GROUP BY j.value`,
      );
      recomputeFacet(
        'regions',
        'album_regions',
        'region_key',
        `SELECT j.value AS key, COUNT(*) AS count
           FROM tracks t, json_each(t.region_keys) j
          GROUP BY j.value`,
      );
      recomputeFacet(
        'series',
        'album_series',
        'serie_key',
        `SELECT key, COUNT(*) AS count FROM (
           SELECT DISTINCT t.id AS track_id, s.serie_key AS key
             FROM tracks t JOIN album_series s ON s.album_id = t.album_id
           UNION
           SELECT DISTINCT t.id AS track_id, j.value AS key
             FROM tracks t, json_each(t.track_series_keys) j
         ) GROUP BY key`,
      );

      const albumCountRow = db
        .prepare('SELECT COUNT(*) AS count FROM albums WHERE track_only = 0')
        .get() as { count: number };
      const trackCountRow = db
        .prepare('SELECT COUNT(*) AS count FROM tracks')
        .get() as { count: number };
      const albumTrackSum = db
        .prepare('SELECT COALESCE(SUM(track_count), 0) AS count FROM albums')
        .get() as { count: number };
      const albumCount = Number(albumCountRow.count);
      const trackCount = Number(trackCountRow.count);
      if (Number(albumTrackSum.count) !== trackCount) {
        throw new IncrementalFallbackError(
          'album track counts do not match the track table',
        );
      }
      const regionCountRow = db
        .prepare('SELECT COUNT(*) AS count FROM regions')
        .get() as { count: number };
      const builtAt = new Date().toISOString();
      const upsert = db.prepare(
        `INSERT INTO meta(key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
      upsert.run('fingerprint', data.fingerprint);
      upsert.run('version', String(data.version));
      upsert.run('album_count', String(albumCount));
      upsert.run('track_count', String(trackCount));
      upsert.run('region_count', String(Number(regionCountRow.count)));
      upsert.run('built_at', builtAt);
      upsert.run('last_mdate', data.watermark.lastMdate);
      upsert.run('max_id', String(data.watermark.maxId));
      db.exec('COMMIT');

      this.albumCount = albumCount;
      this.trackCount = trackCount;
      this.version = data.version;
      this.fingerprint = data.fingerprint;
      this.buildSignature = data.buildSignature;
      this.refreshedAt = new Date(builtAt);
      this.lastMdate = data.watermark.lastMdate;
      this.maxId = data.watermark.maxId;
      this.databaseBytes = this.currentDatabaseBytes();
      this.reloadSearchNames();
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Transaction may not have started.
      }
      if (
        error instanceof RankInvariantError ||
        error instanceof RankRebalanceLimitError ||
        error instanceof RankOverflowError
      ) {
        throw new IncrementalFallbackError(error.message);
      }
      throw error;
    }
  }

  private currentDatabaseBytes(): number {
    const pages = Number(
      this.db.prepare('PRAGMA page_count').get()?.page_count ?? 0,
    );
    const size = Number(
      this.db.prepare('PRAGMA page_size').get()?.page_size ?? 0,
    );
    return pages * size;
  }

  /**
   * Open an already-built index file. Returns null when the file is not a
   * complete happy-trails index or was built with a different schema or
   * signature; the caller then rebuilds. Used by the main thread both for the
   * index builder worker's output and for the file persisted at startup.
   */
  static openExisting(
    databasePath: string,
    expectedBuildSignature?: string,
  ): SqliteIndex | null {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(databasePath);
      const meta = readIndexMeta(db);
      if (
        !meta ||
        meta.schemaVersion !== SCHEMA_VERSION ||
        (expectedBuildSignature !== undefined &&
          meta.buildSignature !== expectedBuildSignature)
      ) {
        db.close();
        return null;
      }
      registerRandomRank(db);
      return new SqliteIndex(
        db,
        meta.albumCount,
        meta.trackCount,
        meta.version,
        fs.statSync(databasePath).size,
        meta.fingerprint,
        meta.buildSignature,
        meta.builtAt,
        meta.lastMdate,
        meta.maxId,
      );
    } catch {
      try {
        db?.close();
      } catch {
        // The connection may already be closed.
      }
      return null;
    }
  }

  /**
   * Close this connection but keep the file on disk. The builder worker uses
   * this to hand the file to the main thread; the main thread uses it on
   * shutdown so the next start can reuse the index.
   */
  persist(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  /** Close the connection. The index file is deliberately kept for reuse. */
  close(): void {
    this.persist();
  }

  genres(): GenreFacet[] {
    return this.facetRows('genres');
  }

  regions(): GenreFacet[] {
    return this.facetRows('regions');
  }

  series(): GenreFacet[] {
    return this.facetRows('series');
  }

  /**
   * Facet rows with precomputed album and track counts. Tags that occur only
   * on hidden loose-track albums have `albumCount = 0`; the client hides them
   * in Albums mode but still offers them in Tracks mode.
   */
  private facetRows(
    table: 'genres' | 'regions' | 'series',
  ): GenreFacet[] {
    const rows = this.db
      .prepare(
        `SELECT key, name, album_count, track_count
           FROM ${table}
          ORDER BY album_count DESC, name_rank ASC`,
      )
      .all();

    return rows.map((row) => ({
      key: String(row.key),
      name: String(row.name),
      albumCount: Number(row.album_count),
      trackCount: Number(row.track_count),
    }));
  }

  private runAlbumsFilter(
    query: AlbumsQuery,
    filter: AlbumFilter,
  ): { total: number; albums: AlbumSummary[] } {
    const {
      withSql,
      whereSql,
      params: boundParams,
    } = filter;

    const countRow = this.db
      .prepare(
        `${withSql}SELECT COUNT(*) AS total FROM albums a ${whereSql}`,
      )
      .get(...boundParams);
    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { total, albums: [] };

    const order = albumOrderBy(query.sort, query.order, query.seed);
    const rows = this.db
      .prepare(
        `${withSql}SELECT ${ALBUM_SUMMARY_COLUMNS}
         FROM albums a
         ${whereSql}
         ORDER BY ${order.sql}
         LIMIT ? OFFSET ?`,
      )
      .all(
        ...boundParams,
        ...order.params,
        query.limit,
        query.offset,
      ) as unknown as DbAlbumRow[];

    return { total, albums: rows.map(mapAlbumRow) };
  }

  queryAlbums(query: AlbumsQuery): AlbumsResult {
    const plan = queryPlan(query.q);
    const exact = this.runAlbumsFilter(
      query,
      buildAlbumFilterFromAst(plan.exactAst),
    );
    if (exact.total > 0 || !plan.fallbackAst) {
      return { ...exact, libraryVersion: this.version };
    }
    const fallback = this.runAlbumsFilter(
      query,
      buildAlbumFilterFromAst(plan.fallbackAst),
    );
    return { ...fallback, libraryVersion: this.version, fallback: 'all-words' };
  }

  /**
   * Aggregate the albums matched by an album search by their parsed album
   * artists. Artists are ordered by folded name for stable A–Z pagination.
   */
  private runArtistsFilter(
    query: ArtistsQuery,
    filter: AlbumFilter,
  ): { total: number; artists: ArtistFacet[] } {
    const { withSql, whereSql, params } = filter;
    const source = `
      FROM (
        SELECT a.id, a.track_count FROM albums a ${whereSql}
      ) filtered
      JOIN album_artists aa ON aa.album_id = filtered.id`;

    const totalRow = this.db
      .prepare(
        `${withSql}SELECT COUNT(DISTINCT aa.artist_key) AS total ${source}`,
      )
      .get(...params) as { total?: number } | undefined;
    const total = Number(totalRow?.total ?? 0);
    if (total === 0) return { total, artists: [] };

    const rows = this.db
      .prepare(
        `${withSql}
         SELECT MIN(aa.artist) AS name,
                COUNT(DISTINCT filtered.id) AS album_count,
                SUM(filtered.track_count) AS track_count
         ${source}
         GROUP BY aa.artist_key
         ORDER BY name COLLATE NOCASE, name
         LIMIT ? OFFSET ?`,
      )
      .all(...params, query.limit, query.offset) as Array<{
      name: string;
      album_count: number;
      track_count: number;
    }>;

    return {
      total,
      artists: rows.map((row) => ({
        name: row.name,
        albumCount: Number(row.album_count),
        trackCount: Number(row.track_count),
      })),
    };
  }

  queryArtists(query: ArtistsQuery): ArtistsResult {
    const plan = queryPlan(query.q);
    const exact = this.runArtistsFilter(
      query,
      buildAlbumFilterFromAst(plan.exactAst),
    );
    if (exact.total > 0 || !plan.fallbackAst) {
      return { ...exact, libraryVersion: this.version };
    }
    const fallback = this.runArtistsFilter(
      query,
      buildAlbumFilterFromAst(plan.fallbackAst),
    );
    return { ...fallback, libraryVersion: this.version, fallback: 'all-words' };
  }

  /** Whether the album with this key matches an album search query. */
  albumMatchesQuery(key: string, q: string): boolean {
    if (key.length === 0 || key.length > 4096) return false;
    const { withSql, whereSql, params } = buildAlbumFilter(q);
    const row = this.db
      .prepare(
        `${withSql}SELECT 1 FROM albums a ${whereSql} AND a.key = ? LIMIT 1`,
      )
      .get(...params, key);
    return row !== undefined;
  }

  /** Album summary for one opaque key, used by the track-list dialog. */
  albumForKey(key: string): AlbumSummary | null {
    if (key.length === 0 || key.length > 4096) return null;
    const row = this.db
      .prepare(`SELECT ${ALBUM_SUMMARY_COLUMNS} FROM albums a WHERE a.key = ?`)
      .get(key) as unknown as DbAlbumRow | undefined;
    return row ? mapAlbumRow(row) : null;
  }

  private buildTrackFilter(searchAst: SearchNode | null): AlbumFilter {
    const where: string[] = [];
    const params: Array<string | number> = [];

    const ctes: string[] = [];
    const cteParams: string[] = [];

    /**
     * Match a phrase against one or more `track_search` columns. Trigram
     * indexes only phrases of three or more characters; shorter phrases fall
     * back to `instr()` scans.
     */
    const ftsTerm = (
      columns: readonly string[],
      phrase: string,
      fullWord: boolean,
    ): string => {
      const matchText = fullWord ? ` ${phrase} ` : phrase;
      if ([...phrase].length >= 3) {
        const name = `track_term_${ctes.length}`;
        const columnFilter =
          columns.length === 1
            ? (columns[0] ?? '')
            : `{${columns.join(' ')}}`;
        ctes.push(
          `${name} AS MATERIALIZED (
             SELECT rowid FROM track_search
              WHERE track_search MATCH ?
           )`,
        );
        cteParams.push(`${columnFilter} : ${ftsPhrase(matchText)}`);
        return `EXISTS (SELECT 1 FROM ${name} WHERE ${name}.rowid = t.id)`;
      }

      params.push(...columns.map(() => matchText));
      return `(${columns
        .map((column) => `instr(t.${column}, ?) > 0`)
        .join(' OR ')})`;
    };

    /**
     * Match `albumartist:` against the album-level parsed album-artist text.
     * The track rows do not duplicate the album text; the materialized CTE
     * resolves matching album ids through `t.album_id`.
     */
    const albumSearchTerm = (phrase: string, fullWord: boolean): string => {
      const matchText = fullWord ? ` ${phrase} ` : phrase;
      if ([...phrase].length >= 3) {
        const name = `album_term_${ctes.length}`;
        ctes.push(
          `${name} AS MATERIALIZED (
             SELECT rowid FROM album_search
              WHERE album_search MATCH ?
           )`,
        );
        cteParams.push(`search_albumartist : ${ftsPhrase(matchText)}`);
        return `EXISTS (SELECT 1 FROM ${name} WHERE ${name}.rowid = t.album_id)`;
      }
      params.push(matchText);
      return `EXISTS (
        SELECT 1 FROM albums a
         WHERE a.id = t.album_id AND instr(a.search_albumartist, ?) > 0
      )`;
    };

    /**
     * Match a bare term against the track fields (including the track's own
     * album/source text), the track's own genre/region tags, and album-level
     * series names. The branches are materialized as one UNION so a broad term
     * such as "jazz" is not evaluated with a correlated subquery for every
     * track.
     */
    const allTerm = (phrase: string, fullWord: boolean): string => {
      const branches: string[] = [];
      const matchText = fullWord ? ` ${phrase} ` : phrase;
      const matchesName = (search: string): boolean =>
        fullWord
          ? ` ${search} `.includes(` ${phrase} `)
          : search.includes(phrase);

      if ([...phrase].length >= 3) {
        branches.push(
          `SELECT rowid AS id FROM track_search
            WHERE track_search MATCH ?`,
        );
        cteParams.push(
          `{search_title search_artist search_album search_composer} : ${ftsPhrase(matchText)}`,
        );
      } else {
        branches.push(
          `SELECT id FROM tracks
            WHERE instr(search_title, ?) > 0
               OR instr(search_artist, ?) > 0
               OR instr(search_album, ?) > 0
               OR instr(search_composer, ?) > 0`,
        );
        cteParams.push(matchText, matchText, matchText, matchText);
      }

      const addTrackTagKeys = (
        names: readonly SearchName[],
        column: 'genre_keys' | 'region_keys' | 'track_series_keys',
      ): void => {
        const keys = names
          .filter((item) => matchesName(item.search))
          .map((item) => item.key);
        if (keys.length === 0) return;
        const placeholders = keys.map(() => '?').join(', ');
        branches.push(
          `SELECT t.id FROM tracks t
            WHERE EXISTS (
              SELECT 1 FROM json_each(t.${column}) tag
               WHERE tag.value IN (${placeholders})
            )`,
        );
        cteParams.push(...keys);
      };

      const addSeriesKeys = (names: readonly SearchName[]): void => {
        const keys = names
          .filter((item) => matchesName(item.search))
          .map((item) => item.key);
        if (keys.length === 0) return;
        const placeholders = keys.map(() => '?').join(', ');
        branches.push(
          `SELECT t.id FROM tracks t
             JOIN album_series tag ON tag.album_id = t.album_id
            WHERE tag.serie_key IN (${placeholders})`,
        );
        cteParams.push(...keys);
      };

      addTrackTagKeys(this.genreSearchNames, 'genre_keys');
      addTrackTagKeys(this.regionSearchNames, 'region_keys');
      addTrackTagKeys(this.seriesSearchNames, 'track_series_keys');
      addSeriesKeys(this.seriesSearchNames);

      if (branches.length === 0) return '0';

      const name = `all_term_${ctes.length}`;
      ctes.push(`${name} AS MATERIALIZED (${branches.join(' UNION ')})`);
      return `EXISTS (SELECT 1 FROM ${name} WHERE ${name}.id = t.id)`;
    };

    const termSql = (term: SearchTermNode): string => {
      // Genres and regions are per-track tags in track mode.
      if (term.field === 'genre' || term.field === 'region') {
        const key =
          term.field === 'genre'
            ? genreKey(term.value)
            : regionKey(term.value);
        if (!key || CONTROL_CHARS.test(key)) return '0';

        const column =
          term.field === 'genre' ? 'genre_keys' : 'region_keys';
        params.push(key);
        return `EXISTS (
          SELECT 1 FROM json_each(t.${column}) tag
           WHERE tag.value = ?
        )`;
      }

      // Series can come from the album ({...}/allowlist) or from the track's
      // TRACKS_FOLDERS entry.
      if (term.field === 'serie') {
        const key = seriesKey(term.value);
        if (!key || CONTROL_CHARS.test(key)) return '0';
        params.push(key, key);
        return `(
          EXISTS (
            SELECT 1 FROM album_series ase
             WHERE ase.album_id = t.album_id AND ase.serie_key = ?
          )
          OR EXISTS (
            SELECT 1 FROM json_each(t.track_series_keys) tag
             WHERE tag.value = ?
          )
        )`;
      }

      if (term.wholeField) {
        switch (term.field) {
          case 'all':
            return trackAllWholeFieldSql(params, term.value);
          case 'albumartist':
            return containmentSql(
              params,
              't.album_id',
              ALBUM_ARTIST_ENTITIES,
              queryArtistKeys(term.value),
            );
          case 'artist': {
            const keys = queryArtistKeys(term.value);
            if (keys.length === 0) return '0';
            const trackCredit = containmentSql(
              params,
              't.id',
              TRACK_ARTIST_ENTITIES,
              keys,
            );
            const albumCredit = containmentSql(
              params,
              't.album_id',
              ALBUM_ARTIST_ENTITIES,
              keys,
            );
            return `((COALESCE(trim(t.artist), '') <> '' AND ${trackCredit}) OR (COALESCE(trim(t.artist), '') = '' AND ${albumCredit}))`;
          }
          case 'composer':
            return containmentSql(
              params,
              't.id',
              TRACK_COMPOSER_ENTITIES,
              queryComposerKeys(term.value),
            );
          case 'track': {
            const key = normalizedValue(term.value);
            if (!key) return '0';
            params.push(key);
            return 't.title_key = ?';
          }
          case 'album': {
            const key = normalizedValue(term.value);
            if (!key) return '0';
            params.push(key);
            return `EXISTS (
              SELECT 1 FROM albums a
               WHERE a.id = t.album_id AND a.title_key = ?
            )`;
          }
          default:
            return '0';
        }
      }

      const phrase = foldAlnum(term.value).trim();
      if (!phrase || CONTROL_CHARS.test(phrase)) return '0';

      switch (term.field) {
        case 'track':
          return ftsTerm(['search_title'], phrase, term.fullWord === true);
        case 'album':
          return ftsTerm(['search_album'], phrase, term.fullWord === true);
        case 'artist':
          return ftsTerm(['search_artist'], phrase, term.fullWord === true);
        case 'albumartist':
          return albumSearchTerm(phrase, term.fullWord === true);
        case 'composer':
          return ftsTerm(['search_composer'], phrase, term.fullWord === true);
        case 'all':
          // Bare terms match the track's own metadata, the track's own
          // album/source text, the track's own genre/region tags, and
          // album-level series. They deliberately do not match the whole
          // album search text, which would make every track of an album match
          // a guest artist or composer credited on a different track.
          return allTerm(phrase, term.fullWord === true);
        default:
          return '0';
      }
    };

    const nodeSql = (node: SearchNode): string => {
      switch (node.kind) {
        case 'term':
          return termSql(node);
        case 'and':
          return `(${nodeSql(node.left)} AND ${nodeSql(node.right)})`;
        case 'or':
          return `(${nodeSql(node.left)} OR ${nodeSql(node.right)})`;
        case 'not':
          // SQL NOT of a NULL comparison stays NULL, which WHERE treats as
          // false. Treat unknown as non-matching before negating so a negated
          // field still includes rows whose column is NULL.
          return `NOT (COALESCE(${nodeSql(node.expr)}, 0))`;
      }
    };

    if (searchAst) where.push(nodeSql(searchAst));

    return {
      withSql: ctes.length > 0 ? `WITH ${ctes.join(', ')} ` : '',
      whereSql: where.length > 0 ? `WHERE ${where.join(' AND ')}` : '',
      params: [...cteParams, ...params],
    };
  }

  private runTrackFilter(
    query: TracksQuery,
    filter: AlbumFilter,
  ): { total: number; tracks: TrackSummary[] } {
    const { withSql, whereSql, params: boundParams } = filter;

    const countRow = this.db
      .prepare(
        `${withSql}SELECT COUNT(*) AS total FROM tracks t ${whereSql}`,
      )
      .get(...boundParams);
    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { total, tracks: [] };

    const order = trackOrderBy(query.sort, query.order, query.seed);
    const rows = this.db
      .prepare(
        `${withSql}SELECT
           t.id, t.title,
           COALESCE(NULLIF(trim(t.artist), ''), al.artist) AS artist,
           t.composer,
           al.artist AS album_artist,
           t.year, t.track, t.disc, t.duration, t.playable,
           t.genre_names, t.region_names, t.track_series_names,
           al.key AS album_key, al.album AS album
         FROM tracks t
         JOIN albums al ON al.id = t.album_id
         ${whereSql}
         ORDER BY ${order.sql}
         LIMIT ? OFFSET ?`,
      )
      .all(
        ...boundParams,
        ...order.params,
        query.limit,
        query.offset,
      ) as unknown as DbTrackRow[];

    return { total, tracks: rows.map(mapTrackSummaryRow) };
  }

  queryTracks(query: TracksQuery): TracksResult {
    const plan = queryPlan(query.q);
    const exact = this.runTrackFilter(
      query,
      this.buildTrackFilter(plan.exactAst),
    );
    if (exact.total > 0 || !plan.fallbackAst) {
      return { ...exact, libraryVersion: this.version };
    }
    const fallback = this.runTrackFilter(
      query,
      this.buildTrackFilter(plan.fallbackAst),
    );
    return { ...fallback, libraryVersion: this.version, fallback: 'all-words' };
  }

  /**
   * Tracks belonging to the albums matched by an album-mode search. Used by
   * Play all so the client receives one flat, track-level page instead of
   * fetching every album's track list.
   */
  private runAlbumTrackFilter(
    query: TracksQuery,
    filter: AlbumFilter,
  ): { total: number; tracks: TrackSummary[] } {
    const { withSql, whereSql, params } = filter;

    const countRow = this.db
      .prepare(
        `${withSql}SELECT COUNT(*) AS total
           FROM albums a
           JOIN tracks t ON t.album_id = a.id
           ${whereSql}`,
      )
      .get(...params);
    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { total, tracks: [] };

    const order = albumTrackOrderBy(query.sort, query.order, query.seed);
    const rows = this.db
      .prepare(
        `${withSql}SELECT
           t.id, t.title,
           COALESCE(NULLIF(trim(t.artist), ''), a.artist) AS artist,
           t.composer,
           a.artist AS album_artist,
           t.year, t.track, t.disc, t.duration, t.playable,
           t.genre_names, t.region_names, t.track_series_names,
           a.key AS album_key, a.album AS album
         FROM albums a
         JOIN tracks t ON t.album_id = a.id
         ${whereSql}
         ORDER BY ${order.sql}
         LIMIT ? OFFSET ?`,
      )
      .all(
        ...params,
        ...order.params,
        query.limit,
        query.offset,
      ) as unknown as DbTrackRow[];

    return { total, tracks: rows.map(mapTrackSummaryRow) };
  }

  queryAlbumTracks(query: TracksQuery): TracksResult {
    const plan = queryPlan(query.q);
    const exact = this.runAlbumTrackFilter(
      query,
      buildAlbumFilterFromAst(plan.exactAst),
    );
    if (exact.total > 0 || !plan.fallbackAst) {
      return { ...exact, libraryVersion: this.version };
    }
    const fallback = this.runAlbumTrackFilter(
      query,
      buildAlbumFilterFromAst(plan.fallbackAst),
    );
    return { ...fallback, libraryVersion: this.version, fallback: 'all-words' };
  }

  /** Delimited series keys for an album, used by the track matcher. */
  serieKeysFor(album: string, artist: string): string {
    const albumRow = this.db
      .prepare('SELECT id FROM albums WHERE key = ?')
      .get(albumKey(album, artist));
    if (!albumRow) return '';

    const rows = this.db
      .prepare(
        `SELECT serie_key
           FROM album_series
          WHERE album_id = ?
          ORDER BY position`,
      )
      .all(Number(albumRow.id));
    const keys = rows
      .map((row) => String(row.serie_key))
      .filter(Boolean);
    return keys.length > 0 ? `\u0000${keys.join('\u0000')}\u0000` : '';
  }

  coverPathFor(album: string, artist: string): string | null {
    const row = this.db
      .prepare('SELECT cover_path FROM albums WHERE key = ?')
      .get(albumKey(album, artist));
    return typeof row?.cover_path === 'string' ? row.cover_path : null;
  }

  /** Common album folder derived from the source paths, or null. */
  albumFolderFor(album: string, artist: string): string | null {
    const row = this.db
      .prepare('SELECT folder_path FROM albums WHERE key = ?')
      .get(albumKey(album, artist));
    return typeof row?.folder_path === 'string' ? row.folder_path : null;
  }

  /** Representative track path for one raw source/disc cover. */
  discCoverPathFor(
    album: string,
    artist: string,
    sourceKey: string,
  ): string | null {
    const row = this.db
      .prepare(
        `SELECT s.cover_path
           FROM album_sources s
           JOIN albums a ON a.id = s.album_id
          WHERE a.key = ? AND s.source_key = ?
          LIMIT 1`,
      )
      .get(albumKey(album, artist), sourceKey);
    return typeof row?.cover_path === 'string' ? row.cover_path : null;
  }
}
