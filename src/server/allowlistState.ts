import { config } from './config.js';
import type { SeriesAllowlistEntry } from './search.js';

/**
 * Live allowlist state for the running server. Config snapshots the files at
 * startup; the change watcher updates these values when the files change so
 * request-time parsing and the next index build use the new rules.
 */
let artistEntries: readonly string[] = config.artistAllowlist;
let albumEntries: readonly string[] = config.albumAllowlist;
let seriesEntries: readonly SeriesAllowlistEntry[] = config.seriesAllowlist;

export function currentArtistAllowlist(): readonly string[] {
  return artistEntries;
}

export function currentAlbumAllowlist(): readonly string[] {
  return albumEntries;
}

export function currentSeriesAllowlist(): readonly SeriesAllowlistEntry[] {
  return seriesEntries;
}

export function setArtistAllowlist(entries: readonly string[]): void {
  artistEntries = entries;
}

export function setAlbumAllowlist(entries: readonly string[]): void {
  albumEntries = entries;
}

export function setSeriesAllowlist(
  entries: readonly SeriesAllowlistEntry[],
): void {
  seriesEntries = entries;
}
