# Differential reindexing prototypes

Throwaway validation scripts for the assumptions in
[`docs/features/differential-reindexing.md`](../../../docs/features/differential-reindexing.md).
They do not change application code or the source database (the PostgreSQL
script is read-only and opt-in).

Run all commands from the repository root. Results below were observed on
2026-12-17 with Node 24.22.2 and SQLite 3.53.4.

## Scripts

| Script | Assumption validated | Command |
| --- | --- | --- |
| [`sqlite-delta.mjs`](sqlite-delta.mjs) | The persisted FTS triggers keep `album_search`/`track_search` in sync through incremental inserts, search-column updates, deletes, and FK cascade deletes; rollback reverts content and FTS; `INSERT OR REPLACE` is unsafe. | `node --import tsx scripts/prototypes/differential-reindexing/sqlite-delta.mjs` |
| [`gap-ranks.mjs`](gap-ranks.mjs) | Gap (sparse) ranks preserve dense-rank ordering and collator/folded-key ties through random add/remove/rename operations, and dramatically reduce rank churn on insertion. | `node --import tsx scripts/prototypes/differential-reindexing/gap-ranks.mjs` |
| [`wal-concurrency.mjs`](wal-concurrency.mjs) + [`wal-worker.mjs`](wal-worker.mjs) | A worker `node:sqlite` connection can write the live WAL database while the main connection reads; readers keep snapshot isolation across commits; rollback works. | `node scripts/prototypes/differential-reindexing/wal-concurrency.mjs` |
| [`copy-swap.mjs`](copy-swap.mjs) | Copy-and-swap publication keeps the open main connection on the old inode after `rename` while a new connection sees the new data; measures the copy cost. | `node scripts/prototypes/differential-reindexing/copy-swap.mjs` |
| [`manifest-diff.mjs`](manifest-diff.mjs) | A 410k-row `source_rows` manifest fits in a reasonable size; JS-map and SQL temp-table diff strategies are fast and agree on added/removed/modified sets. | `node scripts/prototypes/differential-reindexing/manifest-diff.mjs` |
| [`pg-scan.mjs`](pg-scan.mjs) | Read-only PostgreSQL benchmark for fingerprint timing, per-row hash scan timing, keyset pagination, `mdate` watermark plan, triggers/indexes, and a targeted album query. | `node --import tsx scripts/prototypes/differential-reindexing/pg-scan.mjs --run` |

## Observed results

### `sqlite-delta.mjs`

- `node:sqlite`'s `DatabaseSync` enables foreign key constraints by default
  (`PRAGMA foreign_keys = 1`; `recursive_triggers = 0` on a fresh connection).
- Track insert, `search_title` update, non-search update, delete, album
  insert/update/delete, FK cascade delete, explicit delete + insert, and
  transaction rollback all leave `album_search`/`track_search` consistent
  (FTS5 `'integrity-check'` passes) and return the expected matches.
- Deleting an `albums` row with FK enabled cascades to `tracks` and fires the
  `tracks_ad` trigger (no stale `track_search`); with
  `enableForeignKeyConstraints: false` the cascade does not run and the track
  row/search entry remains.
- `INSERT OR REPLACE` into `albums` cascaded-deleted the album's tracks **and**
  left the old `album_search` tokens matching (the album delete trigger does
  not fire under `recursive_triggers = 0`), confirming that explicit
  delete + insert is required.

### `gap-ranks.mjs`

- Fuzz: 1,254 display names / 1,252 folded keys (including collator-numeric
  ties `Vol 1`/`Vol 01`, accented/folded-key ties, and punctuation ties),
  200 add/remove/rename operations, 9 rebalances; order and tie groups match
  dense ranks throughout.
- Churn test: 20,000 keys, 200 insertions immediately after uniformly random
  names. Dense ranks changed on average **9,366.7** existing keys per
  insertion; gap ranks changed **0** (max 0, 0 rebalances in this run).

### `wal-concurrency.mjs`

- Uncommitted worker updates are invisible to the main connection.
- A long-lived main read transaction keeps its snapshot across a worker
  commit and sees the new data after the transaction ends.
- Worker rollback leaves committed data intact.
- `-wal` and `-shm` sidecars exist beside the database while connections are
  open.

### `copy-swap.mjs`

- Renaming a modified copy over the stable path leaves the open main
  connection reading the old inode; a fresh connection reads the new file.
  The same holds while the main connection is inside a read transaction.
- Synthetic copy speed on this machine: 256 MB in **~160 ms** (~1.5–1.6 GB/s);
  extrapolating linearly to 373 MB gives ~230–250 ms. This likely benefits
  from the page cache; treat it as a best case.

### `manifest-diff.mjs` (410,000 rows)

- Manifest table size: **29.2 MB** (`source_rows(id PK, hash TEXT)` with
  64-char hashes); insert of 410k rows took ~1.6–1.7 s including synthetic
  hash generation.
- SQL approach (TEMP `snapshot` table + joins): snapshot insert ~1.5–1.7 s
  (including hash generation); added/removed/modified ~40–55 ms each; one
  combined `FULL OUTER JOIN` query ~207–210 ms. All results matched the
  expected 10 added / 5 removed / 20 modified ids.
- JS Map approach: load 410k rows into a `Map` ~725–740 ms, clone ~90 ms,
  diff ~85–90 ms; ~95–100 MB heap including both maps. Results matched.
- These timings exclude PostgreSQL network transfer; see `pg-scan.mjs`.

### `pg-scan.mjs`

Not run in this environment. It requires `--run` (or `ALLOW_PG_SCAN=1`) and
runs only `SELECT`, `EXPLAIN`, and a session `SET statement_timeout`. It
prints fingerprint timing, keyset-paginated row-hash scan timing, `mdate`
watermark and keyset query plans, existing triggers/indexes on `music`, and a
targeted album aggregate timing.

## Caveats

- These are synthetic benchmarks intended to validate directions and
  magnitudes, not production guarantees.
- `manifest-diff.mjs` measures only the diff step; it does not include
  PostgreSQL transfer, real hash computation costs, or the SQLite apply.
- The copy timing was measured on a warm local filesystem.
