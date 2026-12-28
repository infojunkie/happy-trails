# Differential reindexing

Status: **Implemented** — Option 2 (`mdate` / `id` watermark), sparse ranks, and incremental album/artist/track updates.

## Goal

Keep the persisted SQLite search index current by reading only the source rows
that changed since the previous snapshot and applying only the affected album
work, instead of rebuilding the whole index. The full rebuild remains the
fallback for unsupported changes and for every pre-existing non-database
rebuild trigger.

No PostgreSQL schema or DDL change is needed. The incremental path only issues
read-only `SELECT`s against the existing `music` columns `id` and `mdate`,
using the `music.id` primary key and `music_mdate_idx`.

## What stays a full rebuild

`Library` attempts an incremental update **only** when the cheap database
fingerprint is the sole rebuild reason. All existing rebuild triggers keep
their previous full-rebuild behavior:

- no persisted index, incomplete/incompatible index, or schema/build-signature
  mismatch (`SCHEMA_VERSION`, source/config/build changes);
- build-affecting configuration or startup changes;
- a meaningful artist/series allowlist edit;
- a failed initial/fallback build or retry without an index;
- any incremental fallback condition described below, including more than
  5,000 watermark rows, a sparse-rank rebalance/overflow/invariant failure, or
  failure during apply.

The SQLite schema stores the source watermark in `meta` alongside the existing
fingerprint: `last_mdate` is the highest included `music.mdate` at the
snapshot, formatted with microseconds (`YYYY-MM-DDTHH:MM:SS.US`), and `max_id`
is the highest included `music.id` (`MAX(m.id)`). Both are captured by the
same `REPEATABLE READ` fingerprint query as the full build, so the watermark
and fingerprint describe one source snapshot.

## Incremental flow

1. **Cheap gate.** `Library.checkForChanges()` keeps running the existing
   fingerprint check (row count, `MAX(date)`, `MAX(mdate)`, `SUM(filesize)`,
   `MAX(id)`). If the fingerprint, config, and allowlists are unchanged,
   nothing happens.
2. **Watermark read.** When the fingerprint is the only trigger,
   `loadIncrementalChanges()` opens one `REPEATABLE READ` transaction and runs:

   ```sql
   SELECT ... -- same track projection as the full build, plus included flag
   FROM music m
   WHERE m.mdate > $last_mdate::timestamp OR m.id > $max_id
   ORDER BY m.id
   ```

   The query deliberately does not filter `fs_online`/`IGNORE_FOLDERS`, so a
   row that now leaves the indexed set is still returned and can be removed.
   The same transaction re-reads the current fingerprint and watermark.
3. **Classify and check counts.** Changed rows are classified against the
   existing SQLite `tracks` ids using
   [`trackLocations()`](../../src/server/sqlite.ts): existing included rows are
   modifications, included rows absent from SQLite are additions, and returned
   rows that are no longer included are removals. The predicted track count
   (`old tracks + additions - removals`) is compared with the snapshot count.
4. **ID reconciliation for deletes.** The watermark cannot see deleted rows.
   If the predicted count differs from the snapshot count (or a row entered or
   left the filtered set without moving `mdate`), the caller snapshots all
   included source ids (`loadIncludedTrackIds()`) and compares them with the
   SQLite `tracks` ids. This finds deleted/removed ids and add/re-included ids;
   any added id not already returned by the watermark is fetched by
   `loadTrackRowsByIds()`. If the counts still do not reconcile, the update
   falls back to a full rebuild.
5. **Affected albums.** Old album keys come from SQLite for modified/removed
   tracks; new keys use the same normalization/effective-artist helper as the
   build (`incrementalTrackAlbumKey()`). New album keys are created and old
   keys whose last track disappeared are deleted. For each affected album the
   normalized display-title/artist targets are assembled from the existing
   `albums` rows plus the changed rows: raw `music.album` titles are normalized
   to the same display title used by the key. `loadIncrementalAlbumRows()`
   re-reads the full album aggregate and track rows for those targets from one
   `REPEATABLE READ` snapshot and verifies the fingerprint still matches.
6. **SQLite apply.** In file-backed mode `Library` copies the current index to
   a temporary file, opens it, and applies the delta in one
   `BEGIN IMMEDIATE` transaction. On success the copy is reopened/validated,
   atomically renamed over `happy-trails-index.sqlite`, and connections are
   swapped; a failure discards the copy and falls back to a full rebuild. In
   `:memory:` mode the transaction runs in place and rolls back on failure.

## `applyIncremental()` details

- Affected album rows are deleted explicitly with their tracks first
  (`DELETE FROM tracks`, then `DELETE FROM albums`), so the persisted FTS
  triggers remove the old `album_search`/`track_search` entries and the
  `album_*` mapping tables cascade cleanly. All FTS changes use the existing
  triggers; `INSERT OR REPLACE` is not used.
- Each affected album is recomputed from the fresh source aggregate with the
  same accumulator, series detection, genre/region splitting, search-column
  folding, cover preference, comment sorting, and mapping writes as the full
  build. Track rows are rebuilt for the affected albums from the fresh track
  query.
- Sort ranks are **sparse** (`src/server/ranks.ts`). `rank_groups (kind,
  fold_key, rank)` stores a rank per folded key for the `album`, `album_artist`,
  `album_key`, and `track_artist` families. Full builds seed distinct collation
  groups at multiples of `RANK_STEP = 1,048,576`; collator-equal names share a
  rank. A fresh full build always reseeds the table from active values, which
  restores full spacing and drops stale dictionary entries.
- Incremental applies use the existing rank for known values, a midpoint for
  values between neighbours, or `±RANK_STEP` at the ends. New album keys, album
  deletion, renamed albums, new track artists, and removal of an artist's last
  track are therefore handled without rebuilding all tracks. Removed names
  leave harmless stale `rank_groups` entries; ranks are never reused for a
  different collation position.
- If a new value's neighbours have adjacent ranks (a collision), a bounded
  local window around the insertion is redistributed evenly. Existing rows
  whose rank changed are updated in bulk with `CASE` statements on
  `albums.album_rank`, `albums.artist_rank`, `albums.key_rank`,
  `tracks.album_rank` (the album-rank copy), and `tracks.artist_rank`, and the
  corresponding `rank_groups` rows are updated. The window expands outward as
  needed; beyond `MAX_REBALANCE_GROUPS = 512`, safe-integer overflow, or a rank
  invariant failure the apply rolls back and falls back to a full rebuild.
  Collision ties are never split: collator-equal folded keys move together as
  one rank group.
- Genre, region, and series facet tables are small enough to recompute on each
  apply. Album counts are recomputed from `album_*` mappings joined to visible
  albums; track counts are recomputed with SQLite `json_each` over the
  normalized keys stored on `tracks` (series counts union album-level and
  track-folder series once per track). Keys that no longer occur are removed,
  new keys get rows, and `name_rank` is recomputed. Existing facet display
  names are preserved until their key disappears; new keys use the spelling
  seen in the affected aggregate.
- Before commit the apply verifies
  `SUM(albums.track_count) == COUNT(tracks)`. It updates `meta`: `fingerprint`,
  `version`, `album_count`, `track_count`, `region_count`, `built_at`,
  `last_mdate`, and `max_id`.
- A successful apply increments `libraryVersion`, updates `lastRefreshed`, and
  sets `lastChangeReasons` to a concise summary such as
  `database changed: 2 added, 1 removed, 5 modified`. The build log receives a
  `build.incremental` event (counts, affected albums, duration) or
  `build.incremental_fallback` with the reason; the console prints
  `[library] version N: updated index (...)`.

## Deletes, modifications, and caveats

- Inserts are found by `id > max_id` even if `mdate` is older or null.
- Modified rows are found by `mdate > last_mdate`. This relies on the media
  server updating `mdate` for every relevant edit; edits that leave `mdate`
  unchanged are outside what this change-capture option can see.
- Deletes and rows leaving the indexed filter are found by the id
  reconciliation scan when the track count no longer matches. Deleting an
  album's last track deletes the album rows, tracks, mappings, and FTS entries
  incrementally; sparse ranks mean no surviving rows need to shift.
- The existing fingerprint gate is unchanged, so fingerprint-blind edits (no
  change to count/date/mdate/filesize/max id) remain invisible until another
  change or a full rebuild occurs. A fingerprint change that cannot be explained
  by any returned row or deletion (for example an `mdate`-unchanged edit that
  moves `date`) falls back to a full rebuild rather than accepting stale rows.
- `mdate` and `date` are wall-clock `timestamp without time zone` values. The
  watermark compares values as recorded; clock skew or backdated `mdate`
  updates can be missed, which is the documented Option 2 trade-off.
- The full rebuild remains available whenever the incremental path falls back,
  and is still used for every schema/config/allowlist/startup trigger.

## PostgreSQL query notes

The watermark predicate was checked with `EXPLAIN` on the reference database:

```text
Bitmap Heap Scan on music
  Recheck Cond: ((mdate > ...) OR (id > ...))
  -> BitmapOr
       -> Bitmap Index Scan on music_mdate_idx
       -> Bitmap Index Scan on music_pkey
```

The affected-album queries reuse the full-build aggregation/projection
expressions filtered by effective album artist and raw title (or unknown
null/blank album), and are executed in the same snapshot with a fingerprint
equality check.

## Not implemented

These were considered during planning but were not selected or implemented:

- **Manifest diff (`source_rows` hash table)** — Option 1. Store a per-row
  hash of the index-relevant projection and diff an O(N) source scan when the
  fingerprint moves. It would also catch edits that do not move `mdate`, but
  the scan cost and manifest size were traded for the much cheaper `mdate`/`id`
  watermark selected here.
- **PostgreSQL trigger change log** — Option 3. A trigger on `music` would
  append changes to a source-side table for the app to consume. Not selected
  because it requires DDL/write access and ongoing trigger/retention
  maintenance on the media server database; the app remains read-only.
- **Logical replication / WAL decoding** — Option 4. Exact change streaming via
  a replication slot, but with heavy permissions and operational requirements
  that do not fit the Synology appliance deployment model.
- **Periodic reconciliation / stronger fingerprint** — Proposed mitigations for
  edits that leave the current fingerprint unchanged (for example a title-only
  edit that does not update `mdate`). Not implemented; those edits remain
  invisible until another change or a full rebuild.
- **In-place WAL incremental update** — An alternative publication strategy
  that would update the live file through WAL sidecars. Not selected; the
  implementation uses copy-and-swap to keep the index a single disposable file
  and avoid WAL/locking/recovery complexity.
- **Worker-thread incremental apply** — The original publication sketch put
  both the copy and delta apply in a worker. The current implementation copies
  asynchronously and applies the delta in a short main-thread transaction;
  moving the apply itself to a worker remains a future optimization.
- **Alternative rank strategies** — Dense-rank recomputation with batch row
  updates, joining a normalized artist-rank table, and replacing ranks with a
  precomputed sort key were considered. Not selected because the first two
  still rewrite many rows on insertions and the sort-key redesign risks subtle
  `Intl.Collator` ordering differences; sparse ranks with local rebalancing
  were implemented instead.
- **Manual reindex action/API** — A force-rebuild admin action and exposing
  individual fallback reasons in `/api/status` were proposed but not added.

## Tests and verification

[`tests/search/ranks.test.ts`](../../tests/search/ranks.test.ts) covers the
sparse-rank algorithm: seed order/ties versus dense collation, existing/fold
lookup, before/after/midpoint allocation, collision rebalances, window expansion
and cap, tied alias groups moving together, invariant/overflow failures, and a
randomized insert/remove fuzz test that checks dense collation order and plan
accounting.

[`tests/search/incremental.test.ts`](../../tests/search/incremental.test.ts)
compares full builds with incrementally updated indexes across albums, tracks,
facets, searches, and file-backed metadata persistence:

- track metadata update and album aggregate/genre changes;
- adding and deleting tracks in an existing album (including stale FTS tokens);
- moving a track between two existing albums;
- adding new albums and new track artists, renaming an album to a new key,
  deleting an album's last track, removing an artist's last track and re-adding
  it, and adding a new track-only album;
- a file-backed rebalance test that compresses all rank families to adjacent
  ranks, forces collisions across `album`, `album_artist`, `album_key`, and
  `track_artist`, and verifies sorted album/track results against a full build;
- malformed source data rolls back and leaves the index unchanged;
- watermark/fingerprint/version persistence when a file-backed index is
  reopened;
- lookup helpers used by the planner (`trackLocations`, `albumKeyInfo`).

The existing search, storage, allowlist, API, and security suites continue to
cover the full-build, startup restore, configuration, and rebuild-trigger
behavior.
