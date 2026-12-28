import { regionKey } from '../shared/text.js';
import { parseArtists, parseComposers } from './artists.js';
import { config, trackSeriesForPath } from './config.js';
import type { TrackRow } from './db.js';
import { isRegionTag } from './regions.js';
import { foldAlnum, foldSearch, genreKey, splitGenreLabels } from './search.js';
import type { SearchField, SearchNode, SearchTermNode } from './searchQuery.js';
import { queryPlan } from './searchPlan.js';

type TrackFields = Record<SearchField, string> & {
  albumTitle: string;
  titleKey: string;
  artistCreditKeys: string[];
  albumartistKeys: string[];
  composerKeys: string[];
};

// eslint-disable-next-line no-control-regex -- control characters are the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function splitTrackTags(genre: string | null): {
  genres: string[];
  regions: string[];
} {
  const genres: string[] = [];
  const regions: string[] = [];

  for (const name of splitGenreLabels(genre)) {
    if (isRegionTag(name)) regions.push(name);
    else genres.push(name);
  }
  return { genres, regions };
}

function seriesKey(name: string): string {
  return foldSearch(name).replace(/\s+/g, ' ').trim();
}

function normalizedKeys(names: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const name of names) {
    const key = foldAlnum(name).trim();
    if (key) keys.add(key);
  }
  return [...keys];
}

function queryEntityKeys(names: readonly string[]): string[] | null {
  const keys = normalizedKeys(names);
  if (keys.length === 0 || keys.some((key) => CONTROL_CHARS.test(key))) {
    return null;
  }
  return keys;
}

function containsAll(
  have: readonly string[],
  wanted: readonly string[] | null,
): boolean {
  if (wanted === null || wanted.length === 0) return false;
  return wanted.every((key) => have.includes(key));
}

function artistNames(value: string | null | undefined): string[] {
  const names = parseArtists(value);
  return names.length > 0 ? names : [(value ?? '').trim()].filter(Boolean);
}

function trackFields(
  track: TrackRow,
  album: string,
  serieKeys: string,
): TrackFields {
  const rawAlbum = track.source_album ?? '(Unknown Album)';
  const albumArtists = parseArtists(track.album_artist);
  const trackArtists = parseArtists(track.artist);
  const allArtists = [
    track.album_artist,
    ...albumArtists,
    track.artist ?? '',
    ...trackArtists,
  ].join(' ');
  const albumText = [album, rawAlbum].join(' ');
  const composer = track.composer ?? '';
  const { genres, regions } = splitTrackTags(track.genre);
  const genreTags = genres.map(genreKey);
  const regionTags = regions.map(regionKey);
  const albumArtistNames = artistNames(track.album_artist);
  const albumArtistNameKeys = normalizedKeys(albumArtistNames);
  const trackArtistTrimmed = track.artist?.trim() ?? '';
  const effectiveArtistKeys =
    trackArtistTrimmed.length > 0
      ? normalizedKeys(parseArtists(trackArtistTrimmed))
      : albumArtistNameKeys;
  const composerNameKeys = normalizedKeys(parseComposers(composer));
  const folderSeries = trackSeriesForPath(track.path, config.tracksFolders);
  const folderSerieKeys = folderSeries
    .map(seriesKey)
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
    albumTitle: foldAlnum(album).trim(),
    artist: foldAlnum(allArtists),
    albumartist: foldAlnum(albumArtistNames.join(' ')),
    track: foldAlnum(track.title),
    titleKey: foldAlnum(track.title).trim(),
    genre:
      genreTags.length > 0 ? `\u0000${genreTags.join('\u0000')}\u0000` : '',
    region:
      regionTags.length > 0 ? `\u0000${regionTags.join('\u0000')}\u0000` : '',
    serie: serieField,
    composer: foldAlnum(composer),
    artistCreditKeys: effectiveArtistKeys,
    albumartistKeys: albumArtistNameKeys,
    composerKeys: composerNameKeys,
  };
}

function matchesWholeFieldTerm(
  node: SearchTermNode,
  fields: TrackFields,
): boolean {
  if (CONTROL_CHARS.test(node.value)) return false;
  const exact = foldAlnum(node.value).trim();
  const artistKeys =
    node.field === 'albumartist' ||
    node.field === 'artist' ||
    node.field === 'all'
      ? queryEntityKeys(parseArtists(node.value))
      : null;
  const composerKeys =
    node.field === 'composer' || node.field === 'all'
      ? queryEntityKeys(parseComposers(node.value))
      : null;

  switch (node.field) {
    case 'genre':
    case 'region':
    case 'serie': {
      const key =
        node.field === 'genre'
          ? genreKey(node.value)
          : node.field === 'region'
            ? regionKey(node.value)
            : seriesKey(node.value);
      if (!key || CONTROL_CHARS.test(key)) return false;
      return fields[node.field].includes(`\u0000${key}\u0000`);
    }
    case 'albumartist':
      return containsAll(fields.albumartistKeys, artistKeys);
    case 'artist':
      return containsAll(fields.artistCreditKeys, artistKeys);
    case 'composer':
      return containsAll(fields.composerKeys, composerKeys);
    case 'track':
      return exact.length > 0 && fields.titleKey === exact;
    case 'album':
      return exact.length > 0 && fields.albumTitle === exact;
    case 'all': {
      if (
        exact.length > 0 &&
        (fields.titleKey === exact || fields.albumTitle === exact)
      ) {
        return true;
      }
      if (containsAll(fields.artistCreditKeys, artistKeys)) return true;
      if (containsAll(fields.albumartistKeys, artistKeys)) return true;
      if (containsAll(fields.composerKeys, composerKeys)) return true;
      const genre = genreKey(node.value);
      if (
        genre &&
        !CONTROL_CHARS.test(genre) &&
        fields.genre.includes(`\u0000${genre}\u0000`)
      ) {
        return true;
      }
      const region = regionKey(node.value);
      if (
        region &&
        !CONTROL_CHARS.test(region) &&
        fields.region.includes(`\u0000${region}\u0000`)
      ) {
        return true;
      }
      const serie = seriesKey(node.value);
      if (
        serie &&
        !CONTROL_CHARS.test(serie) &&
        fields.serie.includes(`\u0000${serie}\u0000`)
      ) {
        return true;
      }
      return false;
    }
  }
}

function matchesNode(node: SearchNode, fields: TrackFields): boolean {
  switch (node.kind) {
    case 'term': {
      if (node.wholeField) return matchesWholeFieldTerm(node, fields);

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
              : seriesKey(node.value);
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
