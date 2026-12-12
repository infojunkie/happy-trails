import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  currentArtistAllowlist,
  currentSeriesAllowlist,
} from './allowlistState.js';
import { config } from './config.js';

/**
 * Version of the SQLite schema written by `SqliteIndex.build()`. Bump this
 * whenever a table, column, index, or FTS trigger changes. The build signature
 * below also covers the server/shared source, so build-logic changes
 * invalidate a persisted index without relying on a manual bump alone.
 */
export const SCHEMA_VERSION = 17;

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
}

const SIGNATURE_PREFIX = 'happy-trails-index-signature-v1';
const SOURCE_DIRECTORIES = ['server', 'shared'] as const;
const SOURCE_EXTENSIONS = new Set(['.ts', '.js', '.mjs']);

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
    regionTags: config.regionTags,
  });
}

interface SourceFile {
  name: string;
  data: Buffer;
}

function collectSourceFiles(
  root: string,
  directory: string,
  files: SourceFile[],
): void {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(root, fullPath, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SOURCE_EXTENSIONS.has(path.extname(entry.name))) continue;
    files.push({
      name: path.relative(root, fullPath).split(path.sep).join('/'),
      data: fs.readFileSync(fullPath),
    });
  }
}

/**
 * Signature of everything that determines the index contents: schema version,
 * build-affecting configuration, and the server/shared source that performs
 * the parsing and aggregation. Source hashing is deliberate: it also covers
 * development restarts and releases that change build logic without a schema
 * bump. The source files are the sibling `server`/`shared` directories in
 * both `src/` (tsx) and `dist/` (compiled) layouts.
 */
export function indexBuildSignature(): string {
  const hash = createHash('sha256');
  hash.update(`${SIGNATURE_PREFIX}\n`);
  hash.update(String(SCHEMA_VERSION));
  hash.update('\n');
  hash.update(buildConfigPayload());
  hash.update('\n');

  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  const files: SourceFile[] = [];
  for (const directory of SOURCE_DIRECTORIES) {
    const fullPath = path.join(root, directory);
    if (fs.existsSync(fullPath)) collectSourceFiles(root, fullPath, files);
  }
  files.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
  for (const file of files) {
    hash.update(file.name);
    hash.update('\0');
    hash.update(file.data);
    hash.update('\0');
  }

  return hash.digest('hex');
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

  if (
    schemaVersion === null ||
    version === null ||
    albumCount === null ||
    trackCount === null ||
    fingerprint === undefined ||
    buildSignature === undefined ||
    builtAt === undefined ||
    Number.isNaN(Date.parse(builtAt))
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
  };
}
