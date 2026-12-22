import { regionKey } from '../shared/text.js';
import { parseArtists } from './artists.js';
import { config, trackSeriesForPath } from './config.js';
import type { TrackRow } from './db.js';
import { isRegionTag } from './regions.js';
import { foldAlnum, foldSearch, genreKey } from './search.js';
import type { SearchField, SearchNode } from './searchQuery.js';
import { queryPlan } from './searchPlan.js';

type TrackFields = Record<SearchField, string>;

// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function splitTrackTags(genre: string | null): {
  genres: string[];
  regions: string[];
} {
  const genres: string[] = [];
  const regions: string[] = [];

  for (const part of (genre ?? '').split(',')) {
    const name = part.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    if (isRegionTag(name)) regions.push(name);
    else genres.push(name);
  }
  return { genres, regions };
}

function trackFields(
  track: TrackRow,
  album: string,
  serieKeys: string,
): TrackFields {
  const source = track.source_album ?? '(Unknown Album)';
  const albumArtists = parseArtists(track.album_artist);
  const trackArtists = parseArtists(track.artist);
  const allArtists = [
    track.album_artist,
    ...albumArtists,
    track.artist ?? '',
    ...trackArtists,
  ].join(' ');
  const albumText = [album, source].join(' ');
  const composer = track.composer ?? '';
  const { genres, regions } = splitTrackTags(track.genre);
  const genreTags = genres.map(genreKey);
  const regionTags = regions.map(regionKey);
  const albumArtistKeys = albumArtists
    .map((name) => foldAlnum(name).trim())
    .filter(Boolean)
    .map((key) => `\u0000${key}\u0000`)
    .join('');
  const folderSeries = trackSeriesForPath(track.path, config.tracksFolders);
  const folderSerieKeys = folderSeries
    .map((name) => foldSearch(name).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  let serieField = serieKeys;
  for (const key of folderSerieKeys) {
    const marker = `\u0000${key}\u0000`;
    if (!serieField.includes(marker)) serieField += marker;
  }

  return {
    all: foldAlnum(
      [
        albumText,
        allArtists,
        composer,
        ...genres,
        ...regions,
        ...folderSeries,
      ].join(' '),
    ),
    album: foldAlnum(albumText),
    artist: foldAlnum(allArtists),
    albumartist: albumArtistKeys,
    track: foldAlnum(track.title),
    genre:
      genreTags.length > 0 ? `\u0000${genreTags.join('\u0000')}\u0000` : '',
    region:
      regionTags.length > 0 ? `\u0000${regionTags.join('\u0000')}\u0000` : '',
    serie: serieField,
    source: foldAlnum(source),
    composer: foldAlnum(composer),
  };
}

function matchesNode(node: SearchNode, fields: TrackFields): boolean {
  switch (node.kind) {
    case 'term': {
      if (node.field === 'albumartist') {
        const key = foldAlnum(node.value).trim();
        if (!key || CONTROL_CHARS.test(key)) return false;
        return fields.albumartist.includes(`\u0000${key}\u0000`);
      }

      if (
        node.field === 'genre' ||
        node.field === 'region' ||
        node.field === 'serie'
      ) {
        const key =
          node.field === 'genre'
            ? genreKey(node.value)
            : node.field === 'region'
              ? regionKey(node.value)
              : foldSearch(node.value).replace(/\s+/g, ' ').trim();
        if (!key || CONTROL_CHARS.test(key)) return false;
        return fields[node.field].includes(`\u0000${key}\u0000`);
      }

      const value = foldAlnum(node.value).trim();
      if (!value || CONTROL_CHARS.test(value)) return false;
      const field = fields[node.field];
      if (node.fullWord) {
        return ` ${field} `.includes(` ${value} `);
      }
      return field.includes(value);
    }
    case 'and':
      return matchesNode(node.left, fields) && matchesNode(node.right, fields);
    case 'or':
      return matchesNode(node.left, fields) || matchesNode(node.right, fields);
    case 'not':
      return !matchesNode(node.expr, fields);
  }
}

/**
 * Build a predicate for track-level search. The query uses the same parser and
 * folding as the album index; each track is evaluated independently so fielded
 * searches such as `composer:beatles` narrow the track list.
 */
export function createTrackMatcherForAst(
  album: string,
  node: SearchNode | null,
  serieKeys = '',
): (track: TrackRow) => boolean {
  if (!node) return () => true;
  return (track) => matchesNode(node, trackFields(track, album, serieKeys));
}

/** Match a track against any of the given positive query terms. */
export function createTrackTermsMatcher(
  album: string,
  terms: readonly SearchNode[],
  serieKeys = '',
): (track: TrackRow) => boolean {
  if (terms.length === 0) return () => false;
  return (track) => {
    const fields = trackFields(track, album, serieKeys);
    return terms.some((term) => matchesNode(term, fields));
  };
}

export function createTrackMatcher(
  album: string,
  query: string,
  serieKeys = '',
): (track: TrackRow) => boolean {
  return createTrackMatcherForAst(album, queryPlan(query).exactAst, serieKeys);
}
