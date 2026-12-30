import type { AlbumSummary } from '../shared/types.js';

/**
 * Merge an album page into a listing without duplicating keys. Offset pages
 * can overlap when the library changes between requests.
 */
export function appendUniqueAlbums(
  existing: readonly AlbumSummary[],
  incoming: readonly AlbumSummary[],
): AlbumSummary[] {
  const seen = new Set<string>();
  const result: AlbumSummary[] = [];
  for (const album of existing) {
    if (seen.has(album.key)) continue;
    seen.add(album.key);
    result.push(album);
  }
  for (const album of incoming) {
    if (seen.has(album.key)) continue;
    seen.add(album.key);
    result.push(album);
  }
  return result;
}

/** Sanitize a complete album listing, keeping the first occurrence. */
export function uniqueAlbums(albums: readonly AlbumSummary[]): AlbumSummary[] {
  return appendUniqueAlbums([], albums);
}
