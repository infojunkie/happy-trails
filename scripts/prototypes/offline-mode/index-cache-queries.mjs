/** Representative server queries used by both Node and the browser worker. */
export const INDEX_QUERIES = [
  {
    name: 'meta',
    sql: `SELECT key, value FROM meta
           WHERE key IN ('schema_version', 'album_count', 'track_count', 'version')
           ORDER BY key`,
    bind: [],
  },
  {
    name: 'albumSearchTrigram',
    sql: `SELECT COUNT(*) AS n FROM albums a
           WHERE a.track_only = 0
             AND a.id IN (
               SELECT rowid FROM album_search WHERE album_search MATCH ?
             )`,
    bind: ['search_album : "abbey road"'],
  },
  {
    name: 'trackSearchTrigram',
    sql: `SELECT COUNT(*) AS n FROM tracks t
           WHERE t.id IN (
             SELECT rowid FROM track_search WHERE track_search MATCH ?
           )`,
    bind: ['search_title : "the"'],
  },
  {
    name: 'genreJsonEach',
    sql: `SELECT COUNT(*) AS n FROM tracks t
           WHERE EXISTS (
             SELECT 1 FROM json_each(t.genre_keys) tag WHERE tag.value = ?
           )`,
    bind: ['jazz'],
  },
  {
    name: 'topGenres',
    sql: `SELECT key, album_count, track_count FROM genres
           ORDER BY album_count DESC, name_rank ASC
           LIMIT 5`,
    bind: [],
  },
  {
    name: 'randomRank',
    sql: `SELECT id FROM tracks
           ORDER BY random_rank(id, ?) ASC, id ASC
           LIMIT 5`,
    bind: [42],
  },
];

/** Must match the server's seededRank() implementation. */
export function seededRank(id, seed) {
  let value = (id ^ seed) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}
