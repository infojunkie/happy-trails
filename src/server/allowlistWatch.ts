import { createHash } from 'node:crypto';
import fs from 'node:fs';
import {
  parseAlbumAllowlistFile,
  parseArtistAllowlistFile,
  parseSeriesAllowlistFile,
} from './config.js';
import type { SeriesAllowlistEntry } from './search.js';

export interface AllowlistWatchPaths {
  artistPath: string | null;
  albumPath: string | null;
  seriesPath: string | null;
}

export interface AllowlistWatchState extends AllowlistWatchPaths {
  artistHash: string | null;
  albumHash: string | null;
  seriesHash: string | null;
  artistMissing: boolean;
  albumMissing: boolean;
  seriesMissing: boolean;
  artistEntries: string[];
  albumEntries: string[];
  seriesEntries: SeriesAllowlistEntry[];
}

export type AllowlistChange = 'artist' | 'album' | 'series';

export interface AllowlistCheckResult {
  changed: AllowlistChange[];
  state: AllowlistWatchState;
}

/** Human-readable rebuild reasons for changed allowlist files. */
export function allowlistChangeReasons(
  changed: readonly AllowlistChange[],
  paths: AllowlistWatchPaths,
): string[] {
  return changed.map((kind) => {
    const file =
      kind === 'artist'
        ? paths.artistPath
        : kind === 'album'
          ? paths.albumPath
          : paths.seriesPath;
    return `${kind} allowlist changed${file ? ` (${file})` : ''}`;
  });
}

interface FileState {
  hash: string | null;
  missing: boolean;
}

function readFileState(filePath: string | null): FileState {
  if (filePath === null) return { hash: null, missing: false };
  try {
    return {
      hash: createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'),
      missing: false,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hash: null, missing: true };
    }
    throw error;
  }
}

function parseEntries(paths: AllowlistWatchPaths): {
  artistEntries: string[];
  albumEntries: string[];
  seriesEntries: SeriesAllowlistEntry[];
} {
  return {
    artistEntries: parseArtistAllowlistFile(paths.artistPath ?? undefined),
    albumEntries: parseAlbumAllowlistFile(paths.albumPath ?? undefined),
    seriesEntries: parseSeriesAllowlistFile(paths.seriesPath ?? undefined),
  };
}

/** Snapshot the allowlist files and their contents at startup. */
export function createAllowlistWatch(
  paths: AllowlistWatchPaths,
): AllowlistWatchState {
  const entries = parseEntries(paths);
  const artist = readFileState(paths.artistPath);
  const album = readFileState(paths.albumPath);
  const series = readFileState(paths.seriesPath);
  return {
    ...paths,
    artistHash: artist.hash,
    albumHash: album.hash,
    seriesHash: series.hash,
    artistMissing: artist.missing,
    albumMissing: album.missing,
    seriesMissing: series.missing,
    ...entries,
  };
}

/**
 * Re-read changed allowlist files. A whitespace-only edit updates the stored
 * hash without reporting a change, so it never triggers a rebuild. Read errors
 * propagate: the caller keeps the previous state and retries next interval.
 */
export function checkAllowlists(
  state: AllowlistWatchState,
): AllowlistCheckResult {
  const artistFile = readFileState(state.artistPath);
  const albumFile = readFileState(state.albumPath);
  const seriesFile = readFileState(state.seriesPath);
  const changed: AllowlistChange[] = [];
  let artistEntries = state.artistEntries;
  let albumEntries = state.albumEntries;
  let seriesEntries = state.seriesEntries;

  if (!artistFile.missing) {
    if (state.artistMissing || artistFile.hash !== state.artistHash) {
      const next = parseArtistAllowlistFile(state.artistPath ?? undefined);
      if (JSON.stringify(next) !== JSON.stringify(state.artistEntries)) {
        changed.push('artist');
        artistEntries = next;
      }
    }
  }
  if (!albumFile.missing) {
    if (state.albumMissing || albumFile.hash !== state.albumHash) {
      const next = parseAlbumAllowlistFile(state.albumPath ?? undefined);
      if (JSON.stringify(next) !== JSON.stringify(state.albumEntries)) {
        changed.push('album');
        albumEntries = next;
      }
    }
  }
  if (!seriesFile.missing) {
    if (state.seriesMissing || seriesFile.hash !== state.seriesHash) {
      const next = parseSeriesAllowlistFile(state.seriesPath ?? undefined);
      if (JSON.stringify(next) !== JSON.stringify(state.seriesEntries)) {
        changed.push('series');
        seriesEntries = next;
      }
    }
  }

  return {
    changed,
    state: {
      ...state,
      artistHash: artistFile.hash,
      albumHash: albumFile.hash,
      seriesHash: seriesFile.hash,
      artistMissing: artistFile.missing,
      albumMissing: albumFile.missing,
      seriesMissing: seriesFile.missing,
      artistEntries,
      albumEntries,
      seriesEntries,
    },
  };
}
