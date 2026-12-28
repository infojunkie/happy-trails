import pg from 'pg';
import {
  config,
  musicTable,
  trackSeriesForPath,
  trackTable,
} from './config.js';
import {
  resourceSnapshot,
  type BuildLogger,
} from './buildLog.js';
import type { IndexWatermark } from './indexMeta.js';
import { albumAllowlistKeys } from './search.js';

const { Pool } = pg;

export const pool = new Pool({
  ...(config.databaseUrl ? { connectionString: config.databaseUrl } : {}),
  application_name: 'happy-trails',
  max: 5,
  statement_timeout: config.statementTimeoutMs,
  query_timeout: config.statementTimeoutMs + 5_000,
  idleTimeoutMillis: 30_000,
});

pool.on('error', (error) => {
  console.error('[db] idle client error:', error);
});

/**
 * Effective album artist: prefer album_artist, fall back to track artist.
 * Must be kept in sync with the expression used in `loadTracks`.
 */
const ALBUM_ARTIST = `COALESCE(NULLIF(m.album_artist, ''), NULLIF(m.artist, ''), 'Unknown Artist')`;

/**
 * Normalized album title matching `normalizeAlbumName()` in JS: allowlisted
 * literal titles keep their trimmed raw text, blank/null becomes
 * `(Unknown Album)`, and a whitespace-preceded ` // …` suffix is stripped.
 * The placeholder carries the allowlist keys from `albumAllowlistKeys()`.
 */
function normalizedAlbumSql(allowlistPlaceholder: string): string {
  const allowlistKey = `lower(btrim(regexp_replace(m.album, '[[:space:]]+', ' ', 'g')))`;
  return `CASE
    WHEN m.album IS NOT NULL
      AND ${allowlistKey} = ANY(${allowlistPlaceholder}::text[])
      THEN btrim(m.album)
    WHEN m.album IS NULL OR btrim(m.album) = '' THEN '(Unknown Album)'
    WHEN btrim(regexp_replace(m.album, '[[:space:]]+//.*$', '')) <> ''
      THEN btrim(regexp_replace(m.album, '[[:space:]]+//.*$', ''))
    ELSE m.album
  END`;
}

/**
 * SQL predicate: the row's path is not under any configured folder prefix.
 * Each query has a different parameter position, so the caller supplies the
 * placeholder (for example "$2").
 */
function pathNotUnder(column: string, placeholder: string): string {
  return `NOT EXISTS (
    SELECT 1 FROM unnest(${placeholder}::text[]) AS ignored(folder)
     WHERE starts_with(${column}, ignored.folder || '/')
  )`;
}

export interface AlbumRow {
  /** Raw album title; may include a " // <disc label>" suffix. */
  album: string | null;
  artist: string;
  year: number | null;
  track_count: number;
  duration: number;
  latest: string | null;
  genres: string | null;
  /** Distinct track-level artists, folded into the search text. */
  track_artists: string[] | null;
  /** Distinct composer tag values from the tracks. */
  composers: string[] | null;
  /** Distinct non-empty track comments, trimmed. */
  comments: string[] | null;
  /** True when a track title prefixes the album title. */
  title_track: boolean;
  /** Representative file path, used to resolve an AudioStation cover id. */
  cover_path: string;
  /**
   * True when every track of this raw album lives under a configured
   * `TRACKS_FOLDERS` prefix. Such albums keep their track metadata but
   * are omitted from the Albums view. ALBUM_QUERY always sets this; fixture
   * rows may omit it and default to visible.
   */
  track_only?: boolean;
}

export interface TrackRow {
  id: number;
  title: string;
  artist: string | null;
  album_artist: string;
  composer: string | null;
  source_album: string | null;
  genre: string | null;
  year: number | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
  bitrate: number | null;
  frequency: number | null;
  /** Lowercase file extension, used only to decide native playability. */
  format: string | null;
  /** File path; used to resolve a TRACKS_FOLDERS series. */
  path?: string;
}

/** One `music` row as consumed by the in-memory track index. */
export interface TrackIndexRow {
  id: number;
  title: string;
  artist: string | null;
  album_artist: string;
  /** Raw album title; may include a " // <disc label>" suffix. */
  source_album: string | null;
  composer: string | null;
  /** Raw per-track genre tag string (comma/slash/plus-separated). */
  genre: string | null;
  year: number | null;
  track: number | null;
  disc: number | null;
  duration: number | null;
  /** Per-track upload date, ISO-like text. */
  date: string | null;
  /** Lowercase file extension, used only to decide native playability. */
  format: string | null;
  /** File path, used to resolve a TRACKS_FOLDERS series. */
  path?: string;
  /** Track-level series names from TRACKS_FOLDERS. */
  track_series?: string[];
}

const ALBUM_QUERY = `
  SELECT
    m.album AS album,
    ${ALBUM_ARTIST} AS artist,
    MIN(m.year) FILTER (WHERE m.year BETWEEN 1 AND 9999)::int AS year,
    COUNT(*)::int AS track_count,
    COALESCE(SUM(m.duration), 0)::int AS duration,
    to_char(MAX(m.date), 'YYYY-MM-DD"T"HH24:MI:SS') AS latest,
    STRING_AGG(DISTINCT m.genre, ',') AS genres,
    ARRAY_AGG(DISTINCT m.artist)
      FILTER (WHERE m.artist IS NOT NULL AND m.artist <> '') AS track_artists,
    ARRAY_AGG(DISTINCT m.composer)
      FILTER (WHERE m.composer IS NOT NULL AND m.composer <> '') AS composers,
    ARRAY_AGG(DISTINCT btrim(m.comment))
      FILTER (WHERE btrim(m.comment) <> '') AS comments,
    -- A title track makes a repeated album title look like a cover/single
    -- rather than a series; the detector uses this as a negative signal.
    BOOL_OR(left(lower(m.album), char_length(m.title)) = lower(m.title))
      AS title_track,
    -- Hidden only when every track of this raw album sits under a loose
    -- folder; a real album with a stray loose copy stays visible.
    BOOL_AND(EXISTS (
      SELECT 1 FROM unnest($1::text[]) AS f(folder)
       WHERE starts_with(m.path, f.folder || '/')
    )) AS track_only,
    MIN(m.path) AS cover_path
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$2')}
  GROUP BY 1, 2
`;

const TRACK_INDEX_QUERY = `
  SELECT
    m.id,
    m.title,
    m.artist,
    ${ALBUM_ARTIST} AS album_artist,
    m.album AS source_album,
    m.composer,
    m.genre,
    m.year,
    m.track,
    m.disc,
    m.duration,
    to_char(m.date, 'YYYY-MM-DD"T"HH24:MI:SS') AS date,
    lower(substring(m.path from '\\.([^./]+)$')) AS format,
    m.path AS path
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$1')}
  ORDER BY m.id
`;

const TRACK_QUERY = `
  SELECT
    m.id,
    m.title,
    m.artist,
    ${ALBUM_ARTIST} AS album_artist,
    m.composer,
    m.album AS source_album,
    m.genre,
    m.year,
    m.track,
    m.disc,
    m.duration,
    m.bitrate,
    m.frequency,
    lower(substring(m.path from '\\.([^./]+)$')) AS format,
    m.path AS path
  FROM ${musicTable} m
  WHERE ${normalizedAlbumSql('$4')} = $1
    AND ${ALBUM_ARTIST} = $2
    AND m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$3')}
  ORDER BY m.album NULLS LAST, m.disc NULLS LAST, m.track NULLS LAST,
    lower(m.title), m.id
`;

const TRACK_ID_QUERY = `
  SELECT t.id
  FROM ${trackTable} t
  WHERE t.path = $1 AND t.is_virtual = false
  LIMIT 1
`;

const PLAYBACK_IDS_QUERY = `
  SELECT t.id
  FROM ${musicTable} m
  JOIN ${trackTable} t ON t.path = m.path
  WHERE ${normalizedAlbumSql('$4')} = $1
    AND ${ALBUM_ARTIST} = $2
    AND m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$3')}
    AND t.is_virtual = false
  ORDER BY
    m.album NULLS LAST,
    m.disc NULLS LAST,
    m.track NULLS LAST,
    lower(m.title),
    m.id
`;

const PLAYBACK_TRACK_ID_QUERY = `
  SELECT t.id
  FROM ${musicTable} m
  JOIN ${trackTable} t ON t.path = m.path
  WHERE m.id = $1
    AND m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$2')}
    AND t.is_virtual = false
  LIMIT 1
`;

const PLAYBACK_IDS_BY_MUSIC_QUERY = `
  SELECT t.id
  FROM ${musicTable} m
  JOIN ${trackTable} t ON t.path = m.path
  WHERE m.id = ANY($1::int[])
    AND m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$2')}
    AND t.is_virtual = false
  ORDER BY array_position($1::int[], m.id)
`;

const FINGERPRINT_QUERY = `
  SELECT
    COUNT(*)::int AS tracks,
    COALESCE(to_char(MAX(m.date), 'YYYY-MM-DD"T"HH24:MI:SS'), '') AS max_date,
    COALESCE(to_char(MAX(m.mdate), 'YYYY-MM-DD"T"HH24:MI:SS'), '') AS max_mdate,
    COALESCE(to_char(MAX(m.mdate), 'YYYY-MM-DD"T"HH24:MI:SS.US'), '') AS max_mdate_precise,
    COALESCE(SUM(m.filesize), 0)::text AS total_size,
    COALESCE(MAX(m.id), 0)::int AS max_id
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$1')}
`;

interface FingerprintRow {
  tracks: number;
  max_date: string;
  max_mdate: string;
  max_mdate_precise: string;
  total_size: string;
  max_id: number;
}

export interface LibraryFingerprintState {
  fingerprint: string;
  tracks: number;
  watermark: IndexWatermark;
}

function formatFingerprint(row: FingerprintRow | undefined): string {
  if (!row) return '0|||0|0';
  return [
    row.tracks,
    row.max_date,
    row.max_mdate,
    row.total_size,
    row.max_id,
  ].join('|');
}

function fingerprintState(row: FingerprintRow | undefined): LibraryFingerprintState {
  if (!row) {
    return {
      fingerprint: '0|||0|0',
      tracks: 0,
      watermark: { lastMdate: '', maxId: 0 },
    };
  }
  return {
    fingerprint: formatFingerprint(row),
    tracks: row.tracks,
    watermark: {
      lastMdate: row.max_mdate_precise,
      maxId: row.max_id,
    },
  };
}

/**
 * Load the album aggregates, every track row, and the change fingerprint from
 * one repeatable-read snapshot. Independent queries could otherwise straddle a
 * library change and produce an album index whose track counts disagree with
 * its tracks, or store a fingerprint that does not describe the built rows.
 *
 * The track result is one row per `music` row (~400k in production), so it
 * dominates the build's peak memory.
 */
export async function loadLibraryRows(logger?: BuildLogger): Promise<{
  albums: AlbumRow[];
  tracks: TrackIndexRow[];
  fingerprint: string;
  watermark: IndexWatermark;
}> {
  const connectEnd = logger?.time('postgres.connect');
  const client = await pool.connect();
  connectEnd?.();
  try {
    const beginEnd = logger?.time('postgres.begin');
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    beginEnd?.();

    const albumsEnd = logger?.time('postgres.album');
    const albums = await client.query<AlbumRow>(ALBUM_QUERY, [
      config.tracksFolders.map((folder) => folder.prefix),
      config.ignoreFolders,
    ]);
    albumsEnd?.({ rows: albums.rows.length });

    const tracksEnd = logger?.time('postgres.tracks');
    const tracks = await client.query<TrackIndexRow>(TRACK_INDEX_QUERY, [
      config.ignoreFolders,
    ]);
    tracksEnd?.({ rows: tracks.rows.length });

    const fingerprintEnd = logger?.time('postgres.fingerprint');
    const fingerprint = await client.query<FingerprintRow>(FINGERPRINT_QUERY, [
      config.ignoreFolders,
    ]);
    fingerprintEnd?.({ rows: fingerprint.rows.length });

    const commitEnd = logger?.time('postgres.commit');
    await client.query('COMMIT');
    commitEnd?.();

    const transformEnd = logger?.time('postgres.transform_tracks');
    // Resolve the folder series here so the SQLite builder receives a plain
    // per-track list and does not need the path or config.
    const trackRows = tracks.rows.map((row) => {
      const { path: _path, ...rest } = row;
      const trackSeries = trackSeriesForPath(_path, config.tracksFolders);
      // Omit the array for the common case to keep the build's heap down.
      return trackSeries.length > 0
        ? { ...rest, track_series: trackSeries }
        : rest;
    });
    transformEnd?.({ rows: trackRows.length });

    return {
      albums: albums.rows,
      tracks: trackRows,
      fingerprint: formatFingerprint(fingerprint.rows[0]),
      watermark: fingerprintState(fingerprint.rows[0]).watermark,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    logger?.event('postgres.load', 'error', {
      message: error instanceof Error ? error.message : String(error),
      ...resourceSnapshot(),
    });
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Cheap aggregate used to decide whether the in-memory snapshot is stale.
 * Counts and ids catch inserts/deletes; dates/size catch most updates.
 */
export async function loadLibraryFingerprint(): Promise<LibraryFingerprintState> {
  const result = await pool.query<FingerprintRow>(FINGERPRINT_QUERY, [
    config.ignoreFolders,
  ]);
  return fingerprintState(result.rows[0]);
}


const TRACK_PROJECTION = `
    m.id,
    m.title,
    m.artist,
    ${ALBUM_ARTIST} AS album_artist,
    m.album AS source_album,
    m.composer,
    m.genre,
    m.year,
    m.track,
    m.disc,
    m.duration,
    to_char(m.date, 'YYYY-MM-DD"T"HH24:MI:SS') AS date,
    lower(substring(m.path from '\\.([^./]+)$')) AS format,
    m.path AS path
`;

/** Larger watermark deltas switch to the full rebuild path. */
export const INCREMENTAL_MAX_CHANGED_ROWS = 5000;

const CHANGED_TRACKS_QUERY = `
  SELECT
    ${TRACK_PROJECTION},
    (m.fs_online IS NOT FALSE AND ${pathNotUnder('m.path', '$1')}) AS included
  FROM ${musicTable} m
  WHERE (m.mdate > $2::timestamp OR m.id > $3)
  ORDER BY m.id
  LIMIT $4
`;

const TRACKS_BY_IDS_QUERY = `
  SELECT
    ${TRACK_PROJECTION}
  FROM ${musicTable} m
  WHERE m.id = ANY($1::int[])
    AND m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$2')}
  ORDER BY m.id
`;

const INCLUDED_IDS_QUERY = `
  SELECT m.id
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$1')}
  ORDER BY m.id
`;

const ALBUM_INCREMENTAL_QUERY = `
  SELECT
    m.album AS album,
    ${ALBUM_ARTIST} AS artist,
    MIN(m.year) FILTER (WHERE m.year BETWEEN 1 AND 9999)::int AS year,
    COUNT(*)::int AS track_count,
    COALESCE(SUM(m.duration), 0)::int AS duration,
    to_char(MAX(m.date), 'YYYY-MM-DD"T"HH24:MI:SS') AS latest,
    STRING_AGG(DISTINCT m.genre, ',') AS genres,
    ARRAY_AGG(DISTINCT m.artist)
      FILTER (WHERE m.artist IS NOT NULL AND m.artist <> '') AS track_artists,
    ARRAY_AGG(DISTINCT m.composer)
      FILTER (WHERE m.composer IS NOT NULL AND m.composer <> '') AS composers,
    ARRAY_AGG(DISTINCT btrim(m.comment))
      FILTER (WHERE btrim(m.comment) <> '') AS comments,
    BOOL_OR(left(lower(m.album), char_length(m.title)) = lower(m.title))
      AS title_track,
    BOOL_AND(EXISTS (
      SELECT 1 FROM unnest($4::text[]) AS f(folder)
       WHERE starts_with(m.path, f.folder || '/')
    )) AS track_only,
    MIN(m.path) AS cover_path
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$1')}
    AND EXISTS (
      SELECT 1 FROM unnest($2::text[], $3::text[]) AS target(artist, title)
       WHERE target.artist = ${ALBUM_ARTIST}
         AND target.title = ${normalizedAlbumSql('$5')}
    )
  GROUP BY 1, 2
`;

const TRACKS_INCREMENTAL_QUERY = `
  SELECT
    ${TRACK_PROJECTION}
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND ${pathNotUnder('m.path', '$1')}
    AND EXISTS (
      SELECT 1 FROM unnest($2::text[], $3::text[]) AS target(artist, title)
       WHERE target.artist = ${ALBUM_ARTIST}
         AND target.title = ${normalizedAlbumSql('$4')}
    )
  ORDER BY m.id
`;

function transformTrackRow(row: TrackIndexRow & { path?: string }): TrackIndexRow {
  const { path: filePath, ...rest } = row;
  const trackSeries = trackSeriesForPath(filePath, config.tracksFolders);
  return trackSeries.length > 0
    ? { ...rest, track_series: trackSeries }
    : rest;
}

export interface IncrementalChange {
  row: TrackIndexRow;
  included: boolean;
}

export interface IncrementalChangeResult {
  changes: IncrementalChange[];
  state: LibraryFingerprintState;
  /** True when the watermark returned more rows than the incremental cap. */
  overflow: boolean;
}

/** Load rows changed since the watermark and the current snapshot state. */
export async function loadIncrementalChanges(
  watermark: IndexWatermark,
): Promise<IncrementalChangeResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const changed = await client.query<
      TrackIndexRow & { path?: string; included: boolean }
    >(CHANGED_TRACKS_QUERY, [
      config.ignoreFolders,
      watermark.lastMdate || null,
      watermark.maxId,
      INCREMENTAL_MAX_CHANGED_ROWS + 1,
    ]);
    const fingerprint = await client.query<FingerprintRow>(
      FINGERPRINT_QUERY,
      [config.ignoreFolders],
    );
    await client.query('COMMIT');
    const overflow = changed.rows.length > INCREMENTAL_MAX_CHANGED_ROWS;
    return {
      changes: overflow
        ? []
        : changed.rows.map((row) => ({
            row: transformTrackRow(row),
            included: row.included === true,
          })),
      state: fingerprintState(fingerprint.rows[0]),
      overflow,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Snapshot all included source ids for delete/re-add reconciliation. */
export async function loadIncludedTrackIds(
  expectedFingerprint: string,
): Promise<number[] | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const fingerprint = await client.query<FingerprintRow>(
      FINGERPRINT_QUERY,
      [config.ignoreFolders],
    );
    if (formatFingerprint(fingerprint.rows[0]) !== expectedFingerprint) {
      await client.query('ROLLBACK');
      return null;
    }
    const ids = await client.query<{ id: number }>(INCLUDED_IDS_QUERY, [
      config.ignoreFolders,
    ]);
    await client.query('COMMIT');
    return ids.rows.map((row) => row.id);
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Load full track rows for specific ids at the checked snapshot. */
export async function loadTrackRowsByIds(
  ids: number[],
  expectedFingerprint: string,
): Promise<TrackIndexRow[] | null> {
  if (ids.length === 0) return [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const fingerprint = await client.query<FingerprintRow>(
      FINGERPRINT_QUERY,
      [config.ignoreFolders],
    );
    if (formatFingerprint(fingerprint.rows[0]) !== expectedFingerprint) {
      await client.query('ROLLBACK');
      return null;
    }
    const rows = await client.query<TrackIndexRow & { path?: string }>(
      TRACKS_BY_IDS_QUERY,
      [ids, config.ignoreFolders],
    );
    await client.query('COMMIT');
    return rows.rows.map((row) => transformTrackRow(row));
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Load album aggregates and tracks for the affected normalized album targets. */
export async function loadIncrementalAlbumRows(
  targets: Array<{ artist: string; title: string }>,
  expectedFingerprint: string,
): Promise<{ albums: AlbumRow[]; tracks: TrackIndexRow[] } | null> {
  const artists = targets.map((target) => target.artist);
  const titles = targets.map((target) => target.title);
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const fingerprint = await client.query<FingerprintRow>(
      FINGERPRINT_QUERY,
      [config.ignoreFolders],
    );
    if (formatFingerprint(fingerprint.rows[0]) !== expectedFingerprint) {
      await client.query('ROLLBACK');
      return null;
    }
    const allowlist = albumAllowlistKeys();
    const albums = await client.query<AlbumRow>(
      ALBUM_INCREMENTAL_QUERY,
      [
        config.ignoreFolders,
        artists,
        titles,
        config.tracksFolders.map((folder) => folder.prefix),
        allowlist,
      ],
    );
    const tracks = await client.query<TrackIndexRow & { path?: string }>(
      TRACKS_INCREMENTAL_QUERY,
      [config.ignoreFolders, artists, titles, allowlist],
    );
    await client.query('COMMIT');
    return {
      albums: albums.rows,
      tracks: tracks.rows.map((row) => transformTrackRow(row)),
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The transaction may not have started.
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * AudioStation song id for a file path. `music.id` and `track.id` are separate
 * sequences, so the cover API's `music_<id>` value must come from `track`.
 */
export async function loadCoverTrackId(filePath: string): Promise<number | null> {
  const result = await pool.query<{ id: number }>(TRACK_ID_QUERY, [filePath]);
  return result.rows[0]?.id ?? null;
}

const MUSIC_IDS_BY_SHARE_PATH_QUERY = `
  SELECT m.id, m.path
  FROM ${musicTable} m
  WHERE m.fs_online IS NOT FALSE
    AND regexp_replace(m.path, '^/volume[0-9]+', '') = ANY($1::text[])
`;

/**
 * Map AudioStation share paths (`/music/...`) to indexed `music.id` values.
 * `music.path` uses `/volumeN/...`; the volume prefix is normalized away in
 * the query. Playlist pages are small, so this scan is acceptable and the
 * caller caches the result.
 */
export async function loadMusicIdsForSharePaths(
  sharePaths: string[],
): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  if (sharePaths.length === 0) return ids;
  const result = await pool.query<{ id: number; path: string }>(
    MUSIC_IDS_BY_SHARE_PATH_QUERY,
    [sharePaths],
  );
  for (const row of result.rows) {
    const sharePath = row.path.replace(/^\/volume[0-9]+/, '');
    if (!ids.has(sharePath)) ids.set(sharePath, row.id);
  }
  return ids;
}

/** AudioStation song id for one `music` row. */
export async function loadPlaybackTrackIdForMusicId(
  musicId: number,
): Promise<number | null> {
  const result = await pool.query<{ id: number }>(PLAYBACK_TRACK_ID_QUERY, [
    musicId,
    config.ignoreFolders,
  ]);
  return result.rows[0]?.id ?? null;
}

/**
 * AudioStation song ids for an album, ordered by source title, then disc and
 * track. The ids feed the web player's `updateplaylist` call.
 */
/** AudioStation song ids for `music` rows, preserving the given order. */
export async function loadPlaybackTrackIdsForMusicIds(
  musicIds: number[],
): Promise<number[]> {
  if (musicIds.length === 0) return [];
  const result = await pool.query<{ id: number }>(
    PLAYBACK_IDS_BY_MUSIC_QUERY,
    [musicIds, config.ignoreFolders],
  );
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const row of result.rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    ids.push(row.id);
  }
  return ids;
}

export async function loadPlaybackTrackIds(
  album: string,
  artist: string,
): Promise<number[]> {
  const result = await pool.query<{ id: number }>(PLAYBACK_IDS_QUERY, [
    album,
    artist,
    config.ignoreFolders,
    albumAllowlistKeys(),
  ]);
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const row of result.rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    ids.push(row.id);
  }
  return ids;
}

/**
 * All playable tracks belonging to a (possibly merged) album, ordered by raw
 * source title, disc, and track number.
 */
export async function loadTracks(
  album: string,
  artist: string,
): Promise<TrackRow[]> {
  const result = await pool.query<TrackRow>(TRACK_QUERY, [
    album,
    artist,
    config.ignoreFolders,
    albumAllowlistKeys(),
  ]);
  return result.rows;
}
