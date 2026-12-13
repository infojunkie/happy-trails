/**
 * URL-safe identifiers for app entities. Shared by the browser and the server
 * so a playlist key generated for a path can be decoded when the page is
 * served. Playlist ids contain `/` and arbitrary Unicode, so they use a UTF-8
 * base64url round trip instead of a raw path segment.
 */

/** Matches the ids returned by the playlist API. */
const PLAYLIST_ID_PATTERN =
  /^playlist_(?:personal|shared)_(?:normal|smart)\/./;

/**
 * Caps both the raw id and its encoded form. Playlist names come from DSM and
 * are normally short; the limit keeps crafted URLs from reaching the API.
 */
export const MAX_PLAYLIST_ID_LENGTH = 512;
export const MAX_PLAYLIST_KEY_LENGTH = 1024;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded =
    value.replace(/-/g, '+').replace(/_/g, '/') +
    '='.repeat((4 - (value.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** True when `value` is a playlist id this app can address. */
export function isPlaylistId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_PLAYLIST_ID_LENGTH &&
    PLAYLIST_ID_PATTERN.test(value)
  );
}

/** Encode a raw playlist id for use as a path segment. */
export function encodePlaylistKey(id: string): string {
  return bytesToBase64Url(new TextEncoder().encode(id));
}

/** Decode a playlist path segment; returns null when it is malformed. */
export function decodePlaylistKey(key: string): string | null {
  if (key.length === 0 || key.length > MAX_PLAYLIST_KEY_LENGTH) return null;
  const bytes = base64UrlToBytes(key);
  if (!bytes) return null;

  let id: string;
  try {
    id = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  return isPlaylistId(id) ? id : null;
}
