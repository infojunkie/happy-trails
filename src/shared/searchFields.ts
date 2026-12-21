/**
 * Fields recognized by the search expression parser.
 *
 * Shared by the server-side parser and the client-side search dialog so the
 * operator summary shown to users cannot drift from what the parser accepts.
 */
export const SEARCH_FIELDS = [
  'all',
  'album',
  'artist',
  'albumartist',
  'track',
  'genre',
  'region',
  'serie',
  'source',
  'composer',
] as const;

export type SearchField = (typeof SEARCH_FIELDS)[number];

/**
 * Accepted field prefixes, including aliases. Shared so the parser and the
 * search dialog's clickable field names agree on what counts as fielded.
 */
export const SEARCH_FIELD_ALIASES: Readonly<Record<string, SearchField>> = {
  all: 'all',
  any: 'all',
  album: 'album',
  artist: 'artist',
  albumartist: 'albumartist',
  albumartists: 'albumartist',
  album_artist: 'albumartist',
  'album-artist': 'albumartist',
  track: 'track',
  genre: 'genre',
  genres: 'genre',
  region: 'region',
  regions: 'region',
  serie: 'serie',
  label: 'serie',
  source: 'source',
  disc: 'source',
  composer: 'composer',
  composers: 'composer',
};
