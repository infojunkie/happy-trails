# SQLite search index

The album catalogue and every track row are aggregated from PostgreSQL and
written to a SQLite database. The database is persisted and reused on the next
start when its stored fingerprint and build signature still match; otherwise
the change checker rebuilds it in the background. SQLite replaces the previous
JavaScript arrays and `Map`s; query logic now lives in SQL. The API keeps its
existing fields and adds a separate `regions` facet and album field, plus a
track-level search mode.

The implementation is in [`src/server/sqlite.ts`](../src/server/sqlite.ts);
build metadata and the startup signature are in
[`src/server/indexMeta.ts`](../src/server/indexMeta.ts);
normalisation and album keys are in [`src/server/search.ts`](../src/server/search.ts);
country/region detection is in [`src/server/regions.ts`](../src/server/regions.ts).

## Storage

`INDEX_DB_DIR` controls where the database lives:

- A directory path (the default is `$TMPDIR/happy-trails-index`, usually
  `/tmp/happy-trails-index`) holds one stable file,
  `happy-trails-index.sqlite`. The file is reused on the next start when it is
  complete and current.
- `:memory:` keeps the database in the Node process heap and skips all file
  handling. It cannot be persisted, so it is rebuilt on every start. Tests and
  fixtures use this mode by default via the `databasePath` argument of
  `SqliteIndex.build()`.

`Library.prepareIndexStorage()` creates the directory with mode `0700` if
needed, logs the storage mode, and removes stale `happy-trails-index-*` build
files from a previous process. The persistent `happy-trails-index.sqlite` does
not match that prefix, so it is kept. The configured build log is also kept,
whatever its name. The directory is treated as dedicated to one live server;
do not point two running instances at the same directory.

Startup calls `SqliteIndex.openExisting()`, which reads the `meta` table and
rejects the file when the schema version, build signature, or required
metadata does not match. The build signature is a SHA-256 over the schema
version and build-affecting configuration (folders, series lists, artist
parsing, region tags, table names), so `.env` and allowlist edits force a
rebuild. Source files are deliberately excluded: a code change does not
invalidate the index by itself. Bump `SCHEMA_VERSION` when a build-logic
change alters the indexed output. A rejected or missing file is
rebuilt from scratch. When the file is accepted, `Library` adopts its stored
fingerprint, version, counts, and `built_at`, and the normal change checker
runs immediately so changes made while the server was down are picked up in
the background. The checker also hashes `ARTIST_ALLOWLIST_FILE`,
`ALBUM_ALLOWLIST_FILE`, and `SERIES_ALLOWLIST_FILE`: a meaningful edit reloads
the live allowlists, updates the build signature, and triggers the same
rebuild. Rebuild reasons
are written to the console/build log and exposed as `lastChangeReasons` in
`/api/status`; whitespace-only edits update the stored hash without a rebuild.
Missing allowlist files are warnings (`allowlistWarnings` in `/api/status`),
not startup failures; a file that disappears at runtime keeps its last loaded
list until it returns.

In file-backed mode the build runs in a Node worker thread
([`src/server/indexWorker.ts`](../src/server/indexWorker.ts)); the main thread
keeps serving the previous index throughout. The worker has its own PostgreSQL
pool, writes a temporary SQLite file, closes its connection with `persist()`,
and reports success to `Library`. `Library` opens the temporary file with
`SqliteIndex.openExisting()` to validate it, then atomically renames it over
`happy-trails-index.sqlite` and swaps it in. The previous connection is closed
after the swap. `:memory:` mode cannot be handed between threads, so that mode
builds in the main thread.

A failed build closes and deletes the temporary file and leaves the previous
index (and its file) in place. Because the database is built off to the side
and published by rename, the build uses `journal_mode = MEMORY` and
`synchronous = OFF`; no WAL or journal sidecar files are left behind.
Shutdown calls `close()`, which only closes the connection; the file is
deliberately kept for the next start.

Use a local filesystem. SMB/NFS mounts do not provide the POSIX locking and
file semantics SQLite expects, and the atomic rename requires the temporary
file and the stable file to be on the same filesystem. Mount the containing
**directory**, not a single `.sqlite` file. See the
[Deployment storage guidance](deployment.md#persistent-storage) in the
README for volume layout, permissions, and disk sizing.

Measured on a 410k-track library: ~373 MB on disk, ~43–46 s total worker
build, ~560–600 MB peak build RSS, and ~75 MB steady process RSS (the OS page
cache holds the file and is reclaimable). `:memory:` mode peaks around 920 MB
RSS.

Folder prefixes in `IGNORE_FOLDERS` are filtered out in PostgreSQL before the
album aggregate, track rows, fingerprint, album dialog query, and playback-id
queries, so their files never reach SQLite or the API. `TRACKS_FOLDERS`
rows are still indexed; only their albums are flagged `track_only` and hidden
from album-facing surfaces. Ignored rows are removed first, so an ignore entry
wins when both lists match.

## Schema

```sql
CREATE TABLE albums (
  id          INTEGER PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,   -- opaque base64url (album, artist)
  album       TEXT NOT NULL,          -- merged, normalised title
  title_key   TEXT NOT NULL,          -- foldAlnum(album), for album:==
  artist      TEXT NOT NULL,          -- effective album artist, original text
  year        INTEGER,
  track_count INTEGER NOT NULL,
  duration    INTEGER NOT NULL,
  latest      TEXT,                   -- MAX(music.date), ISO-like text
  cover_path  TEXT,                   -- representative file path
  folder_path TEXT,                   -- common parent folder of source paths
  track_only    INTEGER NOT NULL,       -- 1 = every track is in a loose folder
  search_text TEXT NOT NULL,          -- space-padded folded album + artist + sources + guests
  search_album TEXT NOT NULL,         -- space-padded folded album title + source titles
  search_artist TEXT NOT NULL,        -- space-padded folded album, parsed, and track artists
  search_albumartist TEXT NOT NULL,   -- space-padded folded parsed album artists
  search_composer TEXT NOT NULL,      -- space-padded folded composer tags
  album_rank  INTEGER NOT NULL,       -- Intl.Collator rank for album
  artist_rank INTEGER NOT NULL,       -- Intl.Collator rank for artist
  key_rank    INTEGER NOT NULL        -- Intl.Collator rank for key
) STRICT;

CREATE TABLE album_artists (           -- parsed names from artist/album_artist
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  artist   TEXT NOT NULL,
  artist_key TEXT NOT NULL,            -- foldAlnum(artist), used by albumartist:==
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE INDEX album_artists_by_key
  ON album_artists(artist_key, album_id);

CREATE TABLE album_sources (           -- per raw title: opaque key + cover path
  album_id   INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  source_key TEXT NOT NULL,            -- albumSourceKey(raw source title)
  cover_path TEXT NOT NULL,            -- representative track path for the disc
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE INDEX album_sources_by_key
  ON album_sources(album_id, source_key);

CREATE TABLE album_comments (          -- distinct track comments, sorted
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  comment  TEXT NOT NULL,
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE series (
  key         TEXT PRIMARY KEY,        -- folded series/label name
  name        TEXT NOT NULL,           -- canonical first spelling
  name_rank   INTEGER NOT NULL,
  album_count INTEGER NOT NULL,        -- visible albums in this series
  track_count INTEGER NOT NULL         -- tracks of all albums in this series
) STRICT;

CREATE TABLE album_series (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  serie_key TEXT NOT NULL REFERENCES series(key),
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE genres (
  key         TEXT PRIMARY KEY,        -- lowercased, whitespace-collapsed
  name        TEXT NOT NULL,           -- canonical first spelling
  name_rank   INTEGER NOT NULL,
  album_count INTEGER NOT NULL,        -- visible albums carrying this genre
  track_count INTEGER NOT NULL         -- tracks whose own tags carry it
) STRICT;

CREATE TABLE album_genres (
  album_id  INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  genre_key TEXT NOT NULL REFERENCES genres(key),
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE regions (
  key         TEXT PRIMARY KEY,        -- folded country/region name
  name        TEXT NOT NULL,           -- canonical first spelling
  name_rank   INTEGER NOT NULL,
  album_count INTEGER NOT NULL,        -- visible albums carrying this region
  track_count INTEGER NOT NULL         -- tracks whose own tags carry it
) STRICT;

CREATE TABLE album_regions (
  album_id   INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  region_key TEXT NOT NULL REFERENCES regions(key),
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE tracks (
  id              INTEGER PRIMARY KEY,   -- music.id
  album_id        INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  title_key       TEXT NOT NULL,         -- foldAlnum(title), for track:==
  artist          TEXT,                  -- raw track artist; NULL -> album artist
  composer        TEXT,                  -- raw composer tag, for display
  year            INTEGER,
  disc            INTEGER,
  track           INTEGER,
  duration        INTEGER,
  playable        INTEGER NOT NULL,      -- browser-native format? (0/1)
  date            TEXT,                  -- per-track upload date
  genre_names     TEXT NOT NULL,         -- JSON array of this track's genres
  region_names    TEXT NOT NULL,         -- JSON array of this track's regions
  track_series_names TEXT NOT NULL,      -- TRACKS_FOLDERS series names
  track_series_keys  TEXT NOT NULL,      -- folded track-series lookup keys
  search_title    TEXT NOT NULL,         -- space-padded folded track title
  search_artist   TEXT NOT NULL,         -- space-padded folded track artist + album artist
  search_album    TEXT NOT NULL,         -- space-padded folded display album + raw source title
  search_composer TEXT NOT NULL,         -- space-padded folded composer tags
  artist_rank     INTEGER NOT NULL,      -- visible artist, for sorting
  album_rank      INTEGER NOT NULL       -- copied from albums
) STRICT;

CREATE TABLE track_artists (           -- parsed track artist identities
  track_id   INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  artist_key TEXT NOT NULL,            -- foldAlnum(artist)
  PRIMARY KEY (track_id, position)
) STRICT;

CREATE TABLE track_composers (         -- parsed composer identities
  track_id     INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position     INTEGER NOT NULL,
  composer_key TEXT NOT NULL,          -- foldAlnum(composer name)
  PRIMARY KEY (track_id, position)
) STRICT;

CREATE INDEX tracks_artist_order
  ON tracks(artist_rank, album_rank, disc, track, id);
CREATE INDEX tracks_artist_desc
  ON tracks(artist_rank DESC, album_rank, disc, track, id);
CREATE INDEX tracks_album_order
  ON tracks(album_rank, disc, track, id);
CREATE INDEX tracks_album_desc
  ON tracks(album_rank DESC, disc, track, id);
CREATE INDEX tracks_date_order
  ON tracks((date IS NULL), date DESC, album_rank, disc, track, id);
CREATE INDEX tracks_date_asc
  ON tracks((date IS NULL), date ASC, album_rank, disc, track, id);
CREATE INDEX tracks_year_order
  ON tracks((year IS NULL), year DESC, album_rank, disc, track, id);
CREATE INDEX tracks_year_asc
  ON tracks((year IS NULL), year ASC, album_rank, disc, track, id);
CREATE INDEX tracks_by_album ON tracks(album_id);
CREATE INDEX tracks_title_key ON tracks(title_key);
CREATE INDEX albums_title_key ON albums(title_key);
CREATE INDEX track_artists_by_key ON track_artists(artist_key, track_id);
CREATE INDEX track_composers_by_key ON track_composers(composer_key, track_id);

CREATE VIRTUAL TABLE album_search USING fts5(
  search_text,
  search_album,
  search_artist,
  search_albumartist,
  search_composer,
  content = 'albums',
  content_rowid = 'id',
  tokenize = 'trigram'
);

CREATE VIRTUAL TABLE track_search USING fts5(
  search_title,
  search_artist,
  search_album,
  search_composer,
  content = 'tracks',
  content_rowid = 'id',
  tokenize = 'trigram'
);

CREATE TABLE meta (                    -- build metadata, read at startup
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
```

`meta` stores `schema_version`, `build_signature`, `fingerprint`, `version`,
`album_count`, `track_count`, `region_count`, and `built_at`. `openExisting()`
requires the first six and uses them to decide whether the file can be reused.

`album_search` and `track_search` are external-content FTS5 tables: the text
is stored once in the `albums`/`tracks` columns, and FTS5 maintains the
inverted index. Triggers are created after the bulk load and each table is
populated with a single `'rebuild'` command, which is substantially faster than
indexing row by row.

Album titles are normalized by `normalizeAlbumName()` (and the matching SQL
expression in `db.ts`): a whitespace-preceded ` // …` suffix is stripped so
multi-CD titles merge under their base title. Raw titles listed in
`ALBUM_ALLOWLIST_FILE` are matched case- and whitespace-insensitively
(punctuation preserved) and keep their trimmed literal title instead; their
tracks are not merged with the base title and `albumSourceLabel()` returns
`null`.

The separate folded columns are what make fielded search possible. On the album
side, `album` includes the merged title and all raw source titles; `artist`
combines the effective album artist, parsed artists, and track-level artists;
`composer` contains the distinct composer tag values from the tracks.

The track table stores per-track text: `title`; `artist` (track artist plus
album artist); `album` (the album display title plus that track's raw source
title, so `album:` is evaluated per track in Tracks mode); and `composer`.
Series terms resolve through the album index by `album_id`.

Each track also stores its own genre and region names and lookup keys as JSON
arrays (`genre_names`, `region_names`, `genre_keys`, `region_keys`). The names
drive the result-row pills; the keys make `genre:` and `region:` exact
per-track filters.

Album series are stored in `album_series` rather than a folded text column.
`serie:` (alias `label:`) matches `album_series.serie_key` exactly, so query
totals agree with the series facet counts. Values are assembled at build time:

- every `{...}` group is split on `/` (spaces optional) and each token is a
  distinct series; multiple groups each contribute. No other tokenizing is
  applied, so commas, separator words, and punctuation stay in the name.
- albums with no braced series may match `SERIES_ALLOWLIST_FILE`: the file has
  one `Series Name=title substring` entry per line (no `=` means both are the
  same). They are checked in configured order as substrings anywhere in the
  album title, and only the first match is retained. Series are keyed by the
  display name, so entries sharing a name aggregate.
- `SERIES_DENYLIST` is applied
  last: if any entry is a substring of the album title, the album is removed
  from all series.

`TRACKS_FOLDERS` adds track-level series. Each track row stores the series
name(s) of its folder (`track_series_names`) and their folded keys
(`track_series_keys`); the names drive the Track-row pills, and the keys make
`serie:` match in Tracks mode. These tracks are not added to `album_series`, so
their album count stays zero and the series is not rendered in Albums mode.
Track and album series sharing a folded name are the same series: the facet
`track_count` counts each track once even when both apply.

Matching for the allowlist and denylist folds case, accents, and apostrophes.
The field name is parsed in
[`src/server/searchQuery.ts`](../src/server/searchQuery.ts); `detectSeries()`
is in [`src/server/search.ts`](../src/server/search.ts).

## Why trigram?

The old search used `entry.search.includes(token)`, i.e. an arbitrary substring
match. FTS5's default `unicode61` tokenizer supports words and prefixes, not
substrings. The `trigram` tokenizer indexes every three-character sequence, so
a quoted phrase is a substring query.

Each query term becomes either an FTS phrase or, for phrases shorter than three
characters, an `instr()` check on the relevant folded column. FTS phrases are
wrapped in materialized CTEs so the trigram index is used once per term rather
than once per album:

```sql
WITH search_term_0 AS MATERIALIZED (
  SELECT rowid FROM album_search WHERE album_search MATCH ?
)
SELECT ...
  FROM albums a
 WHERE a.track_only = 0
   AND EXISTS (
     SELECT 1 FROM search_term_0 WHERE search_term_0.rowid = a.id
   )
```

The match string includes a field column, for example
`search_album : "abbey road"`. Short phrases use
`instr(a.search_album, ?) > 0`. Boolean `AND`/`OR`/parentheses are composed at
the SQL level from these leaves.

Non-empty folded search columns are stored with one leading and one trailing
space. This costs only two characters per populated column but puts boundary
trigrams in the existing trigram FTS index. The `=` whole-word operator
(`=word`, `="two words"`, `album:="abbey road"`) queries the same FTS phrase
with matching outer spaces (`search_album : " abbey road "`); short terms use
`instr(paddedColumn, ' word ') > 0`. No extra index or per-row post-filter is
needed. Normal substring queries are unchanged.

Both paths use the same `foldAlnum()` output that was written to the index:
NFKD, combining-mark removal, lowercasing, explicit mappings for Latin letters
that NFKD leaves alone (`ø`, `æ`, `œ`, `ß`, `ł`, …), and removal of every
non-alphanumeric character except whitespace. Arabic lam-alef presentation
forms (U+FEF5–U+FEFC) normalize to `لا`, the non-decomposing Bismillah
ligature (U+FDFD) expands to `بسم الله الرحمن الرحيم`, and tatweel/kashida
(U+0640) is removed. Thus `-M-` and `M` match identically, as do `مـحـمـد`
and `محمد`, while `The Beatles` and `TheBeatles` do not. An all-punctuation
value falls back to the punctuation-preserving fold so unrelated names stay
distinct. Exact genre/region/series keys still use `foldSearch()`.

## Query layer

The queries below implement the album listing, search, and facet logic.

### Free-text and fielded search

```sql
WITH search_term_0 AS MATERIALIZED (
  SELECT rowid FROM album_search WHERE album_search MATCH ?
)
SELECT a.key, a.album, a.artist, a.year, a.track_count, a.duration, a.latest
  FROM albums a
 WHERE a.track_only = 0
   AND EXISTS (
         SELECT 1 FROM search_term_0 WHERE search_term_0.rowid = a.id
       )
 ORDER BY a.latest DESC, a.album_rank, a.artist_rank
 LIMIT ? OFFSET ?;
```

Every album listing and album-mode Play all query starts with
`a.track_only = 0`; album-key lookups used by the Tracks view deliberately do
not, so a loose track can still open its album dialog.

`search_text` contains the merged album title, the effective album artist, all
parsed artists, every raw source title, every distinct track-level artist,
composer tag, genre tag, region tag, and series value.
Fielded terms target `search_album`, `search_artist`, `search_albumartist`, or
`search_composer` instead. `track:` is resolved against `track_search` and an
`EXISTS` over `tracks.album_id`, so it returns albums containing a matching
track. `albumartist:` is a substring/whole-word field over parsed album artists
only (`search_albumartist`), excluding track-level guest credits matched by
`artist:`. `genre:`, `region:`, and `serie:` are categorical and match
`album_genres` / `album_regions` / `album_series` exactly, so their totals agree
with the sidebar facet counts. Bare terms target `search_text`. A plain list of
keywords is parsed as one quoted phrase; explicit `AND`/`OR` terms stay
independent.

For a plain unquoted keyword list, the query resolver tries that exact phrase
first. If the mode's exact result total is zero, it retries with an `AND` of
all-field terms for each keyword and reports `fallback: 'all-words'` in the
result/API response. Explicit quotes, fielded/boolean expressions, and single
keywords have no fallback; the album-dialog JavaScript matcher and Pins use the
same phrase-then-AND rule for their own result sets.

A term prefixed with `=` sets `fullWord` on the AST node. The album and track
SQL builders pad the folded term with spaces for both FTS and short-`instr`
paths, and the album-dialog JavaScript matcher checks the same space-bounded
form in its folded field strings. `AND`/`OR`/`NOT(...)` compose these leaves
normally; exact fields (`genre:`, `region:`, `serie:`) already use exact keys
and ignore the flag.

A term prefixed with `==` sets `wholeField` on the AST node and bypasses the
trigram phrase path:

- `album:==` compares `albums.title_key = ?`; `track:==` compares
  `tracks.title_key = ?` (Albums mode checks any track of the album).
- `artist:==` and `composer:==` parse the query value with `parseArtists()` /
  `parseComposers()` and match when one credit line contains every parsed key.
  Tracks store `track_artists` from the track artist tag (falling back to
  `album_artists` only when the track artist is empty) and `track_composers`
  from the composer tag; album mode also checks `album_artists`. Containment is
  expressed with a grouped `EXISTS`: the tag's key rows must include every
  query key (`HAVING COUNT(DISTINCT key) = n`), keeping extra names allowed.
- `albumartist:==` uses the same containment against `album_artists`, so a
  multi-name query such as `"Ketama, Toumani Diabaté, Danny Thompson"` matches
  *Songhai* and a single identity such as `"Ketama"` also matches it.
- Genre, region, and series `==` terms behave like `=`.
- Bare/`all` `==` is an OR across each indexed value's own `==` rule.

The album-dialog JavaScript matcher in `trackSearch.ts` keeps per-credit entity
sets alongside the substring fields and implements the same containment and
title-equality rules.

### Genre, region, and series terms

`genre:`, `region:`, and `serie:` are exact mapping-table lookups, so their
totals match the corresponding facet counts. OR/AND combinations are composed
as usual:

```sql
WHERE EXISTS (
  SELECT 1
    FROM album_genres ag
   WHERE ag.album_id = a.id
     AND ag.genre_key = ?
)
```

Region terms use `album_regions`/`region_key` and the folded region key; series
terms use `album_series`/`serie_key`. `albumartist:==` uses containment over
`album_artists`/`artist_key`; the Artists view groups by the same key and picks
a canonical display spelling with `MIN(artist)`, so its card counts agree with
applying the card's `albumartist:==` term to the current search. The sidebar
facet counts come from the grouped queries below.

### Track search

`queryTracks()` reuses the same parser, folding, materialized CTEs, and boolean
composition against `tracks`. Per-track terms use `track_search` columns:
`track:` targets `search_title`, `artist:` targets `search_artist` (which
contains both the track artist and the album artist), `album:` targets
`search_album` (the display album title plus that track's raw source title),
and `composer:` targets `search_composer`. `albumartist:` resolves the parsed
album-artist text from `album_search`/`albums.search_albumartist` through
`t.album_id`, so the text is stored once per album rather than repeated on
every track. Whole-field `==` terms use `title_key` columns,
`track_artists`/`track_composers`/`album_artists` containment, and album-title
lookups via `album_id`.

Bare/`all` terms are an OR of the four track columns, the track's own
genre/region keys, and album-level series keys. The tag/series branches use
folded `{key, name}` lists cached once per build, which preserves substring
matching without storing per-track tag text.

```sql
-- per-track genre/region tags
EXISTS (
  SELECT 1 FROM json_each(t.region_keys) tag
   WHERE tag.value = ?
)

-- album-level series, or a track's TRACKS_FOLDERS series
EXISTS (
  SELECT 1 FROM album_series ase
   WHERE ase.album_id = t.album_id AND ase.serie_key = ?
)
OR EXISTS (
  SELECT 1 FROM json_each(t.track_series_keys) tag
   WHERE tag.value = ?
)
```

Fielded `genre:` and `region:` terms use the same `json_each` lookup, so only
tracks carrying that tag match. `serie:` matches either the album's series or
the track's folder series. The sidebar shows the facet's `trackCount` in Tracks
mode and its `albumCount` in Albums mode, so each number equals the result of
selecting that filter. The row pills come from
`tracks.genre_names`/`region_names`, plus `track_series_names` for the
track-only series.

The row query joins the album for identity and display pills:

```sql
SELECT t.id, t.title, al.key AS album_key, al.album,
       COALESCE(NULLIF(trim(t.artist), ''), al.artist) AS artist,
       al.artist AS album_artist,
       t.year, t.disc, t.track, t.duration,
       t.genre_names, t.region_names
  FROM tracks t
  JOIN albums al ON al.id = t.album_id
 ORDER BY (t.date IS NULL), t.date DESC, t.album_rank, t.disc, t.track, t.id
 LIMIT ? OFFSET ?;
```

The four sort fields reuse the album meanings: `added` is the per-track upload
date, `released` is the track year, `artist` is the visible artist, and `album`
is the album rank then disc/track. Each accepts `order=asc|desc`.

On the 410k-track reference library, selective fielded track queries answer in
roughly 25–45 ms, exact album-level facet filters in 25–50 ms, and a broad bare
term such as `jazz` (about 100k tracks) in roughly 220 ms. The bare-term
branches are materialized as one `UNION` CTE; composing them as correlated
`EXISTS` subqueries made the same query take several seconds.

### Genre, region, and series facets

Both counts are accumulated while the index is built, so the facets are a
single table read:

```sql
SELECT key, name, album_count, track_count
  FROM genres
 ORDER BY album_count DESC, name_rank ASC;
-- regions and series use the same shape.
```

`album_count` increments once per visible album (`track_only = 0`) carrying the
tag. `track_count` increments once per indexed track carrying it: the track's
own `genre_keys`/`region_keys` for genres and regions, and the series of the
track's album for series. Tracks of hidden `track_only` albums therefore still
contribute to `track_count`, matching what the same filter returns in Tracks
mode. Tags that occur only on hidden albums stay in the table with
`album_count = 0`; the client hides them in Albums mode and shows them in Tracks
mode.

## Adding a new field or facet

Searchable fields are either **substring** fields or **exact** fields. Pick the
kind first; it determines every other change.

| Kind | Use for | Matching | Storage |
| --- | --- | --- | --- |
| Substring | Free-form text where partial matches are useful: titles, artist names, composer strings | FTS5 trigram phrase/substring | Folded `search_*` column |
| Exact | Finite, normalized values that are browsed as facets or exact filters: genres, regions, series | `EXISTS` lookup by key | Values + `album_*` mapping tables |

The split is encoded in
[`src/server/searchQuery.ts`](../src/server/searchQuery.ts): only substring
fields appear in `SEARCH_FIELD_COLUMNS` (a partial map for the album index). In
[`src/server/sqlite.ts`](../src/server/sqlite.ts), `termSql()` in `queryAlbums()`
and `queryTracks()` has an explicit branch for each exact field that performs
the mapping-table lookup; exact fields must never fall through to the FTS path.
Album-level exact fields work in track mode through `t.album_id` without extra
storage. [`src/server/trackSearch.ts`](../src/server/trackSearch.ts) mirrors
the same split for per-track dialog filtering.

A useful test: if the sidebar shows a count for the field, it should be exact,
because the count is computed from the same keys as the query. Substring
matching would make the query total larger than the facet count.

### Substring field

1. **Parser**: add the field to `SEARCH_FIELDS` in
   [`searchQuery.ts`](../src/server/searchQuery.ts), add its aliases to
   `FIELD_ALIASES`, and map it to a SQLite column in `SEARCH_FIELD_COLUMNS` for
   album mode and to a branch in `queryTracks()` for track mode.
2. **Schema and FTS**: in [`sqlite.ts`](../src/server/sqlite.ts), add a folded
   `search_<field> TEXT NOT NULL` column to `albums` and/or `tracks`, add it to
   the matching FTS5 column list, and add it to every trigger column
   list/value in `TRIGGER_SQL`, the bulk `INSERT` statement, and the bound
   values. Bump `schema_version` and `PRAGMA user_version`.
3. **Build**: in the per-album and/or per-track loop, compute
   `const searchField = padSearchColumn(foldAlnum(values.join(' ')))` and
   insert it. Include the raw values in the mode's `all` text if bare terms
   should match the field too.
4. **Track filter**: `TrackFields` is `Record<SearchField, string>`, so
   TypeScript forces a value. Add `field: foldAlnum(...)` in `trackFields()`;
   `matchesNode()` then uses the normal substring path automatically.
5. **Tests/docs**: add parser, search, and API tests in both modes; update the
   search syntax table and the help popup. No mapping table or facet count is
   needed unless the field is also browsed as a facet.

### Exact field and facet

1. **Parser**: add the field to `SEARCH_FIELDS` and `FIELD_ALIASES`, but **do
   not** add it to `SEARCH_FIELD_COLUMNS`.
2. **Storage**: if the field needs its own dimension, add a values table and an
   album mapping table, modeled on `genres`/`album_genres` or
   `series`/`album_series`:

   ```sql
   CREATE TABLE moods (
     key       TEXT PRIMARY KEY,   -- normalized lookup key
     name      TEXT NOT NULL,      -- canonical display name
     name_rank INTEGER NOT NULL
   ) STRICT;

   CREATE TABLE album_moods (
     album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
     position INTEGER NOT NULL,
     mood_key TEXT NOT NULL REFERENCES moods(key),
     PRIMARY KEY (album_id, position)
   ) STRICT;

   CREATE INDEX album_moods_by_mood ON album_moods(mood_key, album_id);
   ```

   During `SqliteIndex.build()`, collect the values per album with the same
   key function the query will use, insert the `moods` rows and the
   `album_moods` mappings, and bump the schema version.
3. **Query**: add a branch to `termSql()` in `sqlite.ts` that normalizes the
   value to the lookup key and returns an exact existence check:

   ```ts
   if (term.field === 'mood') {
     const key = moodKey(term.value);
     if (!key) return '0';
     params.push(key);
     return `EXISTS (
       SELECT 1 FROM album_moods m
        WHERE m.album_id = a.id AND m.mood_key = ?
     )`;
   }
   ```

   `moodKey()` is illustrative: define the normalization once and share it
   between the build, the query, and the track matcher, as `genreKey()` and
   `regionKey()` do. Include the values in `searchText` if bare/`all` terms
   should match them. Because this uses the same keys as the facet count,
   query totals and sidebar counts agree.
4. **Facet count**: add a method beside `genres()`/`regions()`/`series()`
   returning `key`, `name`, and `COUNT(DISTINCT album_id)` ordered by count and
   `name_rank`; expose it through `Library` and `/api/genres`.
5. **Track filter**: TypeScript requires a `TrackFields` entry. Store exact
   keys delimiter-wrapped (as genre/region/serie do), add the field to the
   exact branch in `matchesNode()`, and pass the album's keys to
   `createTrackMatcher()` — see `serieKeysFor()` for the pattern.
6. **Client facet**: add the facet to the sidebar and extend
   [`src/client/facets.ts`](../src/client/facets.ts) (`FacetField`, the parser
   regex, and `buildFacetQuery`) so checkboxes write `<field>:"value"` terms
   and round-trip through the URL.
7. **Tests/docs**: add exactness tests (a partial value returns 0 and the full
   facet name's total equals the facet count), API tests, UI tests, and update
   the search syntax/help docs.

## Country/region detection

`isRegionTag()` classifies a whole genre tag as a location if it matches a
generated or curated name. Names come from:

- `Intl.DisplayNames` for every ISO 3166 alpha-2 code and the UN M49
  macro-region codes, in English, French, German, Spanish, Portuguese, and
  Italian.
- A curated list of subnational regions, islands, constituent countries,
  historical countries, and spelling variants present in this catalogue
  (`Corsica`, `Catalonia`, `Andalusia`, `Sardinia`, `Sicily`, `Byelorussia`,
  `Zaire`, `Grece`, `Columbia`, …).
- Extra names from `REGION_TAGS`.

Matching folds case, accents, ligatures, and apostrophe variants, so `Grèce`
and `Grece` land on the same region key. Raw genre values are split on
commas, slashes, and plus signs before classification, so `Jazz/Brazil`
becomes genre `Jazz` plus region `Brazil`; each resulting label is then
classified as a whole tag.

### Sorting

The old code used `Intl.Collator('en', { sensitivity: 'base', numeric: true })`.
SQLite's built-in collations do not reproduce ICU's accent/case/numeric rules,
so the builder precomputes sparse integer ranks for album titles, album artists,
album keys, and effective track artists. Rank support lives in
[`src/server/ranks.ts`](../src/server/ranks.ts) and is seeded into
`rank_groups(kind, fold_key, rank)`: distinct collation groups start at
multiples of `1,048,576`, leaving space for incremental inserts and local
rebalances without rewriting unrelated rows. Fresh full builds reseed the
spacing. Artist and album ranks compare `foldAlnum()` values, so punctuation
does not affect name order (`-M-` and `M` share a rank). Values that compare
equal share a rank, allowing the same tie-breaking chain as before:

| Sort field | `ORDER BY` (ascending; `order=desc` flips the value term) |
| --- | --- |
| `added` | `(latest IS NULL), latest, album_rank, artist_rank` |
| `released` | `(year IS NULL), year, album_rank, artist_rank` |
| `artist` | `artist_rank, album_rank, key_rank` |
| `album` | `album_rank, artist_rank, key_rank` |
| `random` | `random_rank(id, seed), id` |

The first four fields support `order=asc` and `order=desc`; missing years and
track dates sort last in both directions. The `(column IS NULL)` expression is
the first term, and matching expression indexes (`(year IS NULL), year DESC, …`
and `(year IS NULL), year ASC, …`, and the same for `latest`/`date`) keep deep
`OFFSET` pagination index-backed. The opposite-direction name indexes
(`artist_rank DESC`, `album_rank DESC`) are created alongside the ascending
ones.

`random` ignores `order`. The connection registers a deterministic
`random_rank(id, seed)` SQL function (a 32-bit integer mix); the same seed
returns the same order for every page, so `OFFSET` pagination and Play all
refills never overlap. It has no index and sorts the full matching set, which
is cheap for albums but measurably slower for a 410k-track Tracks-mode query.

### Album details

```sql
SELECT cover_path, folder_path FROM albums WHERE key = ?;

SELECT cover_path FROM album_sources
 WHERE album_id = ? AND source_key = ?;

SELECT comment FROM album_comments
 WHERE album_id = ?
 ORDER BY position;
```

`folder_path` is the longest common parent directory of all raw source
representative paths, or the representative path's folder when the common
prefix is only the share root; it anchors box-set root covers and recursive PDF
artwork. `album_sources` stores one row per raw source title with an opaque
`source_key` (base64url of the raw title) and its representative `cover_path`,
used for per-disc cover requests. `album_comments` holds the distinct, trimmed
`comment` values collected from
all rows merged into the album, sorted so the listing is deterministic. The
album listing's correlated subquery returns them as a JSON array. The shared
album-summary columns also join `album_series`/`series`, so both the listing
and the single-album lookup return each album's series names.

## Build and publication

`SqliteIndex.build()` performs the same row parsing as before (merging
` // …` titles, splitting tags, classifying country/region tags, parsing
artists, collecting composer tags, and assembling braced/allowlisted series),
then:

1. `loadLibraryRows()` runs the album aggregate, the per-track query, and the
   change fingerprint in one `REPEATABLE READ` transaction, so the rows and
   the stored fingerprint come from the same snapshot. In file-backed mode the
   builder worker runs this step and the rest of the sequence; `:memory:` runs
   it in the main thread.
2. Creates a fresh database at the temporary build path (or `:memory:`) and
   the schema.
3. Inserts genres, regions, series, albums, parsed artists, comments, and the
   tag/series mappings in one transaction, yielding to the
   event loop between chunks. It retains an album-key → id/rank map.
4. Inserts every track row, mapping each raw album title + album artist to its
   merged album, computes the track's own genre/region display names, then
   verifies that the inserted track count equals the sum of the album track
   counts.
5. Seeds the sparse rank families (including the track artist ranks) into
   `rank_groups`, and stores build metadata: schema version, build signature,
   fingerprint, library version, counts, `built_at`, and the source watermark
   (`last_mdate` with microseconds and `max_id`) used by incremental
   reindexing.
6. Creates the FTS triggers and rebuilds `album_search` and `track_search`.
   FTS5 `optimize` plus `VACUUM` was measured at ~15 MB saved for ~2 s of
   build time, so the build does not run them.
7. In file-backed mode the worker calls `persist()` (closing without deleting
   the file) and reports success. `Library` validates the temporary file with
   `SqliteIndex.openExisting()`, renames it over
   `happy-trails-index.sqlite`, swaps it in, and closes the previous
   connection. In `:memory:` mode the returned index is used directly.

The old database stays readable throughout the rebuild, so requests are served
without a gap. When a persisted index is reused, the server is ready
immediately; only a first build (or a missing/incompatible file) makes
`/api/status` report `ready:false` and data endpoints return `503`. A failed
build leaves the previous index in place, deletes the temporary file, and is
reported through `/api/status`.

## Change detection and refresh

Instead of rebuilding on a fixed interval, the server runs a cheap aggregate
every `LIBRARY_CHECK_MS` (default 60s): row count, `MAX(date)`, `MAX(mdate)`,
`SUM(filesize)`, and `MAX(id)` over `fs_online` rows. The fingerprint is stored
in the SQLite index at build time and read back when a persisted index is
reused. If it differs from the live fingerprint, the server first tries an incremental
`mdate`/`id` watermark update (see
[Differential reindexing](features/differential-reindexing.md)) when the
database fingerprint is the only trigger. It applies affected albums to a
copied SQLite file, swaps it in atomically, and increments `libraryVersion`.
If the delta cannot be applied safely (for example a sparse-rank rebalance
cap/overflow/invariant failure, an unsupported edge case, or an apply error),
it falls back to the existing full rebuild. Schema/config/allowlist/startup triggers always take the
full-rebuild path.
The first check runs immediately at startup, so a database that changed while
the server was down is picked up without waiting for the first interval. The
same check hashes `ARTIST_ALLOWLIST_FILE` and `SERIES_ALLOWLIST_FILE`: a
meaningful edit reloads the allowlists, rebuilds the artist masking patterns,
recomputes the build signature, and triggers the same atomic rebuild.
Whitespace-only edits update the stored hash without rebuilding; unreadable
files are logged and retried on the next interval. The rebuild reasons
(`database fingerprint changed`, `artist allowlist changed (path)`,
`album allowlist changed (path)`, `series allowlist changed (path)`,
`no index available`, `no persisted index`,
`persisted index is incomplete or incompatible`, `in-memory index`) are
written to the console and the build log and exposed as `lastChangeReasons` in
`/api/status`.
`/api/status` also exposes `libraryVersion`, `lastCheckedAt`, `refreshing`,
and `checkIntervalMs`; `/api/albums` and `/api/genres` include the
`libraryVersion` of the snapshot they served.

Checks are serial: the next check is scheduled only after the previous check
(including any worker rebuild) finishes. A rebuild longer than
`LIBRARY_CHECK_MS` therefore delays the next check rather than overlapping it
or queueing a second rebuild. Changes made during a rebuild are not lost; the
next check compares the live fingerprint with the one stored at the start of
the build and rebuilds again if it moved. The `rebuilding` guard is a second
safety net against concurrent rebuilds.

The frontend polls `/api/status` every 30s (paused while the tab is hidden).
A failed probe retries quickly (starting at 2s and backing off to 30s), and
browser `online`, focus, and visibility events trigger immediate probes. The
same poll carries the session's `authenticated`/`account` state; if the
session disappears, the client clears user-specific UI while leaving an active
stream alone. When the server becomes reachable again, interrupted playback
resumes automatically (or after sign-in when the restored session is no longer
valid). The poll also compares the server's version with the version of the
data it rendered.
When they differ, the header Refresh button lights up with a dot; clicking it
reloads the current view (Albums, Tracks, Artists, Playlists, playlist detail,
or Pins) for the current search/filters. It re-fetches as many pages as were
already loaded and restores the scroll position, clears the track cache, and
updates the loaded version. It never triggers a rebuild. A failed rebuild keeps
serving the old snapshot, and the button stays disabled until a newer version
exists.

The fingerprint catches inserts/deletes (count/id), uploads (`date`), and most
metadata/file changes (`mdate`/size). An update that changes none of those
fields would not be seen; a DB trigger or `pg_stat_user_tables` counters can be
added if that matters. The check is a cheap scan (sub-second); a full rebuild
is the expensive part (~43–46s on the reference library, in a worker thread),
while the incremental path only re-reads the changed rows and affected albums
(it still copies the index file before swapping).

Track lists are **not** cached: opening an album issues a parameterized,
index-backed query against `music` matching the normalized album title and
effective artist, and returns the current rows. The dialog groups tracks by
disc number. Composer tags are surfaced under the track artist only when they
add information (they are suppressed when equal to the track or album artist),
and each parsed composer name links to a top-level search. The client caches
responses for the lifetime of the page.

## Artist parsing and allowlists

Artist parsing applies to the effective album artist and to each track artist.
A punctuation run is a separator only when whitespace surrounds it, so
`Artist A & Artist B`, `Artist A / Artist B`, and `Artist A - Artist B` split,
while `AC/DC`, `Jay-Z`, and `R.E.M.` stay intact. A comma followed by
whitespace is also a separator, so `A, B, C` becomes three names; `A,B`
without the following space is left intact.

Names listed one per line in `ARTIST_ALLOWLIST_FILE` are masked before
separator processing and restored verbatim, so configured names such as
`Earth, Wind & Fire` and `Florence + The Machine` stay intact. There are no
built-in entries. The file format is literal: blank lines are ignored and
a leading `#` is part of the name, so commas, quotes, apostrophes, and pipes
need no escaping.
Matching is case-insensitive and whole-name only, but the original spelling is
preserved. The artist and series allowlist files are re-read on every change
check; a meaningful edit triggers an index rebuild whose reason is recorded in
the build log and `/api/status`, so a container can pick up edits without a
restart when the files come from a directory mount. A missing allowlist file
is not fatal: it is logged, treated as empty at startup, and, if a watched
file disappears later, the last loaded list is kept until the file returns.
Current missing-file warnings are exposed as `allowlistWarnings` in
`/api/status`.
`npm run audit:artists -- path/to/discogs_artists.xml.gz`
streams a Discogs artists dump, finds primary artist names and name variations
that the current rules split, prints the merged allowlist sorted
alphabetically with duplicates removed, and atomically replaces
`ARTIST_ALLOWLIST_FILE` with it. The script reads the current entries before
writing, so nothing is truncated; manual additions, deletions, and name edits
are preserved (the file is de-duplicated and re-sorted), including review
names you chose to add. Run the
underlying node command without `--write-allowlist` to preview the merged
list on stdout instead. The match report (raw tags, occurrence counts,
Discogs spelling) including the review list goes to stderr. Names already in
`ARTIST_ALLOWLIST_FILE` are excluded from suggestions. An optional
`ARTIST_DENYLIST_FILE` (defaults to `artist-denylist.txt` at the project root
when present) lists names that must never be suggested again, one per line.
Missing allowlist or denylist files are warnings; the audit continues with
empty lists. Matches are classified before output: if a split part exactly
matches one of the Discogs entry's members, the tag is
a member billing and is held for review (for example
`Alison Krauss & Union Station`); if a split part is independently established
in the library, the name is also held back because masking it would hide that
artist's discography (for example `Béla Fleck & The Flecktones` vs a solo
`Béla Fleck`, or `Anat Cohen & Trio Brasileiro`); other entries with members
are asserted groups/duos; splits on name-internal punctuation are kept;
unverified collaboration billings (`uncertain`) are also held for review. A
candidate that matches only a Discogs name variation, not the entry's primary
name, is held for review as `name variation`. Only asserted groups and
name-punctuation names are printed to stdout. Candidates whose own name,
matched Discogs primary name, or matched name variation is already in the
allowlist are listed under an **overridden by ARTIST_ALLOWLIST_FILE** report
section instead of the review list. Candidates that are only a nested
sub-span of a larger raw tag whose full string also matches a Discogs entry
are listed as ignored fragments and never added (for example `Wind & Fire`
inside `Earth, Wind & Fire`). The allowlist is re-read after scanning, so
entries added or removed while the audit runs are reflected in the report and
the rewritten file.

Words listed in `ARTIST_SEPARATOR_WORDS` are separators when they are
standalone words surrounded by whitespace; the defaults are
`feat., com, part., avec, with, et, e, con, vs., mit`, and
`ARTIST_SEPARATOR_WORDS` adds more. Longer separators are tried first, so
`y sus` wins over `y su` and `y` when all three are configured. One-letter
words are matched case-sensitively, so `E Street Band` is not
split. Parsed names are exposed as
`artists` in the API and rendered as separate search links (joined by ` · `);
the original string remains in `artist`/`albumArtist`.

## Current boundaries

- Track `genre:` and `region:` filters use the track's own tags. `serie:`
  matches the album's series and, in Tracks mode, a track's `TRACKS_FOLDERS`
  series. Sidebar counts follow the mode (albums or tracks).
- The database is rebuilt in full. Incremental updates would need to consume
  the change stream or a tighter fingerprint and apply upserts; the FTS
  triggers are already in place for row-level updates.
- The persisted index is invalidated by a build signature over the schema
  version and build-affecting configuration. Source files are not part of the
  signature, so build-logic changes must bump `SCHEMA_VERSION` when they alter
  the indexed output. Deleting `happy-trails-index.sqlite` or changing
  `INDEX_DB_DIR` also forces a fresh build; `:memory:` is never persisted.
- In file-backed mode the build runs in a worker thread; `:memory:` builds in
  the main thread. The worker holds the ~400k track rows while building.
  Measured on a 410k-track library: ~373 MB on disk, ~43–46 s total worker
  build, ~560–600 MB peak build RSS, and ~75 MB steady process RSS;
  `:memory:` mode peaks around 920 MB. A startup reuse skips the build
  entirely. A change-triggered rebuild uses two files (~750 MB) or two
  in-memory databases. Streaming and inserting track rows in chunks would
  reduce the build peak; the FTS tables dominate the steady database size.
- Track sorting offers the same `added`, `released`, `artist`, and `album`
  fields in both directions; there is no track-title sort and therefore no
  `title_rank`.
- The expression parser supports `AND`, `OR`, `NOT`, implicit AND,
  parentheses, and quoted phrases.
- Genre values are tokenized on commas, slashes, and plus signs before
  region detection (`Jazz/Brazil` becomes genre `Jazz` + region `Brazil`).
  Multilingual country spellings are not canonicalized into one facet.
