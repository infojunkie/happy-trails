import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  currentAlbumAllowlist,
  currentArtistAllowlist,
  currentSeriesAllowlist,
} from './allowlistState.js';
import { config } from './config.js';

/**
 * Version of the SQLite schema and indexed output. Bump this whenever a table,
 * column, index, or FTS trigger changes, and whenever a change to the build
 * logic alters the indexed data without a schema change. A persisted index is
 * reused until this value or the build-affecting configuration changes.
 */
export const SCHEMA_VERSION = 28;

/** Source watermark used for incremental mdate/id change capture. */
export interface IndexWatermark {
  /** Highest included `music.mdate` at the snapshot, with microseconds. */
  lastMdate: string;
  /** Highest included `music.id` at the snapshot. */
  maxId: number;
}

/** Metadata stored in the index's `meta` table and read back on startup. */
export interface IndexMeta {
  schemaVersion: number;
  buildSignature: string;
  /** Snapshot fingerprint of the PostgreSQL rows used for this build. */
  fingerprint: string;
  /** Library version counter, kept monotonic across restarts. */
  version: number;
  albumCount: number;
  trackCount: number;
  builtAt: string;
  lastMdate: string;
  maxId: number;
}

const SIGNATURE_PREFIX = 'happy-trails-index-signature-v2';

/**
 * Build-affecting configuration. The database fingerprint only covers the
 * `music` table, so a change to any of these must also invalidate the
 * persisted index; otherwise the next start would reuse rows and tags built
 * with the old configuration.
 */
function buildConfigPayload(): string {
  return JSON.stringify({
    schema: config.schema,
    table: config.table,
    trackTable: config.trackTable,
    ignoreFolders: config.ignoreFolders,
    tracksFolders: config.tracksFolders,
    seriesAllowlist: currentSeriesAllowlist(),
    seriesDenylist: config.seriesDenylist,
    artistSeparatorWords: config.artistSeparatorWords,
    artistAllowlist: currentArtistAllowlist(),
    albumAllowlist: currentAlbumAllowlist(),
    regionTags: config.regionTags,
  });
}

/**
 * Signature of the inputs that determine the index contents: the schema
 * version and build-affecting configuration (including the loaded allowlists).
 * Source files are deliberately excluded, so building or upgrading the code
 * does not invalidate a persisted index by itself. Bump `SCHEMA_VERSION` when
 * a build-logic change alters the indexed output.
 */
export function indexBuildSignature(): string {
  return createHash('sha256')
    .update(`${SIGNATURE_PREFIX}\n`)
    .update(String(SCHEMA_VERSION))
    .update('\n')
    .update(buildConfigPayload())
    .digest('hex');
}

/** Rows written to the index's `meta` table. */
export function indexMetaRows(meta: IndexMeta): Array<[string, string]> {
  return [
    ['schema_version', String(meta.schemaVersion)],
    ['build_signature', meta.buildSignature],
    ['fingerprint', meta.fingerprint],
    ['version', String(meta.version)],
    ['album_count', String(meta.albumCount)],
    ['track_count', String(meta.trackCount)],
    ['built_at', meta.builtAt],
    ['last_mdate', meta.lastMdate],
    ['max_id', String(meta.maxId)],
  ];
}

function numericMeta(
  values: ReadonlyMap<string, string>,
  key: string,
): number | null {
  const raw = values.get(key);
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Read and validate the build metadata. Returns null when the file is not a
 * complete happy-trails index (for example a partial file left by a crash or
 * a database written before the metadata existed).
 */
export function readIndexMeta(db: DatabaseSync): IndexMeta | null {
  const rows = db.prepare('SELECT key, value FROM meta').all();
  const values = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.key === 'string' && typeof row.value === 'string') {
      values.set(row.key, row.value);
    }
  }

  const schemaVersion = numericMeta(values, 'schema_version');
  const version = numericMeta(values, 'version');
  const albumCount = numericMeta(values, 'album_count');
  const trackCount = numericMeta(values, 'track_count');
  const fingerprint = values.get('fingerprint');
  const buildSignature = values.get('build_signature');
  const builtAt = values.get('built_at');
  const lastMdate = values.get('last_mdate');
  const maxId = numericMeta(values, 'max_id');

  if (
    schemaVersion === null ||
    version === null ||
    albumCount === null ||
    trackCount === null ||
    fingerprint === undefined ||
    buildSignature === undefined ||
    builtAt === undefined ||
    Number.isNaN(Date.parse(builtAt)) ||
    lastMdate === undefined ||
    maxId === null
  ) {
    return null;
  }

  return {
    schemaVersion,
    buildSignature,
    fingerprint,
    version,
    albumCount,
    trackCount,
    builtAt,
    lastMdate,
    maxId,
  };
}
