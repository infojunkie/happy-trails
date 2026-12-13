/**
 * Path helpers for the app's entity routes. Search and filter state stays in
 * the query string; albums and playlists get a path so they can be linked to
 * and unfurled by social crawlers.
 */

import { decodePlaylistKey, encodePlaylistKey } from '../shared/urlKeys.js';

const ALBUM_PREFIX = '/album/';
const PLAYLIST_PREFIX = '/playlist/';

export type AppPath =
  | { kind: 'album'; key: string }
  | { kind: 'playlist'; id: string }
  | { kind: 'app' };

function entitySegment(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).replace(/\/+$/, '');
  if (segment.length === 0 || segment.includes('/')) return null;
  return segment;
}

/** Resolve the pathname to the entity it addresses, if any. */
export function parseAppPath(pathname: string): AppPath {
  const albumKey = entitySegment(pathname, ALBUM_PREFIX);
  if (albumKey !== null) return { kind: 'album', key: albumKey };

  const playlistKey = entitySegment(pathname, PLAYLIST_PREFIX);
  if (playlistKey !== null) {
    const id = decodePlaylistKey(playlistKey);
    if (id !== null) return { kind: 'playlist', id };
  }

  return { kind: 'app' };
}

/** True when the pathname looks like an album route, valid key or not. */
export function isAlbumPath(pathname: string): boolean {
  return pathname === '/album' || pathname.startsWith(ALBUM_PREFIX);
}

/** True when the pathname looks like a playlist route, valid key or not. */
export function isPlaylistPath(pathname: string): boolean {
  return pathname === '/playlist' || pathname.startsWith(PLAYLIST_PREFIX);
}

export function albumPath(key: string): string {
  return `${ALBUM_PREFIX}${encodeURIComponent(key)}`;
}

export function playlistPath(id: string): string {
  return `${PLAYLIST_PREFIX}${encodePlaylistKey(id)}`;
}
