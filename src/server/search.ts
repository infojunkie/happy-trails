/**
 * Text normalization and opaque album keys shared by the index builder and the
 * query layer. Keeping these in one module guarantees that values folded at
 * insert time and values folded for a query use exactly the same rules.
 */

import { foldAlnum, foldSearch } from '../shared/text.js';
import { currentAlbumAllowlist } from './allowlistState.js';

export { foldAlnum, foldSearch } from '../shared/text.js';

/** Whitespace-delimited, folded search tokens; the unit FTS5 matches. */
export function searchTokens(value: string): string[] {
  return foldAlnum(value)
    .split(/\s+/)
    .filter(Boolean);
}

/** Lowercase key used to compare genres and build filter URLs. */
export function genreKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Split a raw genre tag value into individual labels. Commas, slashes, and
 * plus signs are separators; the rest of the label is preserved. Matches the
 * `/` and `+` splitting used by the place-catalog audit script.
 */
export function splitGenreLabels(value: string | null | undefined): string[] {
  if (!value) return [];
  const labels: string[] = [];
  for (const part of value.split(/[,/+]/)) {
    const name = part.trim().replace(/\s+/g, ' ');
    if (name) labels.push(name);
  }
  return labels;
}

export function albumKey(album: string, artist: string): string {
  return Buffer.from(JSON.stringify([album, artist]), 'utf8').toString(
    'base64url',
  );
}

export function decodeAlbumKey(
  key: string,
): { album: string; artist: string } | null {
  if (key.length === 0 || key.length > 4096) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(key, 'base64url').toString('utf8'),
    );
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const album: unknown = parsed[0];
    const artist: unknown = parsed[1];
    if (typeof album !== 'string' || typeof artist !== 'string') return null;
    if (album.length > 1024 || artist.length > 1024) return null;
    return { album, artist };
  } catch {
    return null;
  }
}

/** Comparison key for ALBUM_ALLOWLIST_FILE: case/whitespace-insensitive. */
export function albumAllowlistKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

let cachedAllowlistSource: readonly string[] | null = null;
let cachedAllowlistKeys = new Set<string>();

function albumAllowlistKeySet(): Set<string> {
  const entries = currentAlbumAllowlist();
  if (entries !== cachedAllowlistSource) {
    cachedAllowlistSource = entries;
    cachedAllowlistKeys = new Set(entries.map(albumAllowlistKey));
  }
  return cachedAllowlistKeys;
}

/** SQL-ready allowlist keys, matching the SQL normalization expression. */
export function albumAllowlistKeys(): string[] {
  return [...albumAllowlistKeySet()];
}

function isAlbumAllowlisted(album: string): boolean {
  const keys = albumAllowlistKeySet();
  return keys.size > 0 && keys.has(albumAllowlistKey(album));
}

/**
 * Collapse multi-CD album titles such as "Album // Bonus Tracks" to "Album".
 * The separator must be preceded by whitespace, so stylised titles that use
 * "//" inline (e.g. "...jazz//techno//triphop") are left untouched. Titles
 * matching ALBUM_ALLOWLIST_FILE stay literal.
 */
export function normalizeAlbumName(album: string): string {
  if (isAlbumAllowlisted(album)) return album.trim();
  const base = album.replace(/\s+\/\/.*$/, '').trim();
  return base.length > 0 ? base : album;
}

/**
 * Display-safe label derived from a raw album title such as
 * "Album // Bonus Tracks": the trimmed text after the whitespace-preceded
 * "//", but only when the prefix matches the merged album title. Everything
 * else, including allowlisted literal titles, returns null so the client can
 * fall back to a disc-number heading.
 */
export function albumSourceLabel(
  rawAlbum: string | null,
  album: string,
): string | null {
  if (rawAlbum === null || isAlbumAllowlisted(rawAlbum)) return null;
  const match = /^(.*?)\s+\/\/\s*(.*)$/.exec(rawAlbum);
  if (!match) return null;
  const base = (match[1] ?? '').trim();
  const label = (match[2] ?? '').trim();
  return base === album && label.length > 0 ? label : null;
}

/** One `SERIES_ALLOWLIST_FILE` entry: a display name and its title substring. */
export interface SeriesAllowlistEntry {
  name: string;
  match: string;
}

/** Any content inside curly braces, e.g. "Album {Blue Note}". */
const CURLY_SERIES = /\{([^{}]+)\}/g;

/** Case/accent/apostrophe-insensitive key for series-name comparisons. */
function seriesNameKey(value: string): string {
  return foldSearch(value)
    .replace(/['’`´]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueSeries(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const series: string[] = [];
  for (const value of values) {
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    const key = seriesNameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    series.push(name);
  }
  return series;
}

/**
 * Series names inside `{...}` groups, in title order. Every group is split on
 * "/" (spaces are optional) and each token is a distinct series; no other
 * tokenizing is applied. Multiple groups each contribute their tokens.
 */
export function bracedSeries(album: string): string[] {
  const names: string[] = [];
  for (const match of album.matchAll(CURLY_SERIES)) {
    const value = (match[1] ?? '').trim();
    if (!value) continue;
    for (const part of value.split('/')) {
      const name = part.trim().replace(/\s+/g, ' ');
      if (name) names.push(name);
    }
  }
  return uniqueSeries(names);
}

/**
 * Final per-album series list.
 *
 * - Albums with `{...}` tokens use only those tokens; the allowlist is not
 *   consulted for them.
 * - Otherwise, the first `SERIES_ALLOWLIST_FILE` entry (configured order) whose
 *   folded match substring occurs anywhere in the album title contributes its
 *   display name. Different entries may map to the same name; the index keys
 *   series by that name, so those albums aggregate into one series.
 * - Finally, if any `SERIES_DENYLIST` entry occurs anywhere in the album
 *   title, the album is removed from all series.
 */
export function detectSeries(
  album: string,
  allowlist: readonly (string | SeriesAllowlistEntry)[] = [],
  denylist: readonly string[] = [],
): string[] {
  const albumKey = seriesNameKey(album);
  let series = bracedSeries(album);

  if (series.length === 0) {
    for (const rawEntry of allowlist) {
      const entry =
        typeof rawEntry === 'string'
          ? { name: rawEntry, match: rawEntry }
          : rawEntry;
      const key = seriesNameKey(entry.match);
      if (key && albumKey.includes(key)) {
        const name = entry.name.replace(/\s+/g, ' ').trim();
        if (name) series = [name];
        break;
      }
    }
  }

  if (series.length === 0) return [];

  const denied = denylist.some((entry) => {
    const key = seriesNameKey(entry);
    return key.length > 0 && albumKey.includes(key);
  });
  return denied ? [] : series;
}
