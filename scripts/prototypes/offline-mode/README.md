# Offline mode prototypes

Throwaway validation scripts for the assumptions in
[`docs/features/offline-mode.md`](../../../docs/features/offline-mode.md).
They do not change the application code or the server index.

## Requirements

- Playwright browsers installed (`npx playwright install`).
- For `index-cache.mjs`: SQLite Wasm is not an application dependency yet.
  Install it without saving:

  ```bash
  npm install --no-save @sqlite.org/sqlite-wasm
  ```

- A persisted server index, normally `data/happy-trails-index.sqlite`, or pass
  `--index=/path/to/index.sqlite`.

Results below were observed on 2026-12-19 with Node 24.22.2, Playwright 1.65.0,
`@sqlite.org/sqlite-wasm` 3.55.0-build1, and the local
`data/happy-trails-index.sqlite` (438,845,440 bytes; 408,161 tracks, 26,108
visible albums, schema 18).

## Scripts

| Script | Assumption validated | Command |
| --- | --- | --- |
| [`index-cache.mjs`](index-cache.mjs) + [`index-cache-worker.mjs`](index-cache-worker.mjs) + [`index-cache.html`](index-cache.html) + [`index-cache-queries.mjs`](index-cache-queries.mjs) | The server SQLite index can be streamed into browser OPFS, opened with SQLite Wasm in a Web Worker, queried with FTS5 trigram/`json_each`/custom `random_rank`, and returns the same results as `node:sqlite`; measure download, OPFS write, open, query latency, reload reuse, and storage quota. | `node scripts/prototypes/offline-mode/index-cache.mjs --browser=chromium` (also `firefox`, `webkit`) |
| [`connectivity.mjs`](connectivity.mjs) + [`connectivity.html`](connectivity.html) + [`connectivity-sw.js`](connectivity-sw.js) | `online`/`offline` browser events, a periodic backend probe detecting HTTP failures while `navigator.onLine` is true, and a cached service-worker app shell surviving an offline reload. | `node scripts/prototypes/offline-mode/connectivity.mjs --browser=chromium` (also `firefox`, `webkit`) |

## Observed results: `index-cache.mjs`

SQLite Wasm 3.55.0 supports everything the server index needs:

- `FTS5` with the `trigram` tokenizer (the trigram tokenizer is compiled in).
- `json_each`, `STRICT` tables, and registered scalar functions
  (`db.createFunction('random_rank', ...)`, callback signature
  `(ctxPtr, ...values)`).
- All six representative queries matched `node:sqlite` on the same file.

Chromium (first load took ~17 s wall):

| Metric | Value |
| --- | --- |
| SQLite Wasm init | 71 ms |
| HTTP fetch + OPFS write (438.8 MB) | 2,564 ms |
| `OpfsDb` open | 7.6 ms |
| OPFS file size | 438,845,440 bytes |
| Storage estimate (before → after) | 0 → ~438.8 MB used, ~10.7 → ~11.2 GB quota |
| Page reload reusing OPFS file | ~5 ms open; queries matched again |

Query timings, server `node:sqlite` vs browser (Chromium / Firefox):

| Query | Node | Chromium Wasm | Firefox Wasm |
| --- | ---: | ---: | ---: |
| `meta` read | 0.3 ms | 33 ms | 149 ms |
| album FTS `search_album : "abbey road"` | 0.9 ms | 77 ms | 94 ms |
| track FTS `search_title : "the"` | 41 ms | 6,434 ms | 1,132 ms |
| `json_each` genre filter (`jazz`, 408k rows) | 123 ms | 6,174 ms | 1,616 ms |
| top genres | 0.2 ms | 4 ms | 45 ms |
| `random_rank` full scan/sort | 82 ms | 1,600 ms | 1,419 ms |

Important performance finding: SQLite Wasm queries are 20–150× slower than
native `node:sqlite` on this 408k-track index for full-scan/FTS-sorted work.
Album searches and top facets stay usable (tens of ms), but a broad track
search or `json_each` genre filter takes several seconds in Chromium and
~1–1.6 s in Firefox. Offline mode needs either a reduced client index, fewer
scans (e.g. precomputed facets/normalized tag tables), or an explicit scope
that keeps expensive track-mode queries server-only/limited.

Other findings:

- **COOP/COEP is required** for SQLite Wasm OPFS (as documented by the
  package): `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. The prototype server sends
  both.
- **Firefox:** OPFS + SQLite Wasm work; reload reuses the cached file (~24 ms
  open). Queries are faster than Chromium but still much slower than native.
- **WebKit (Playwright build):** `navigator.storage.getDirectory()` fails with
  `UnknownError` in both page and worker, so `sqlite3.oo1.OpfsDb` is
  unavailable (`OPFS VFS is unavailable`). A fallback (in-memory/IndexedDB VFS
  or unsupported-cache state) is required; real Safari/iOS support must be
  checked separately.
- **`navigator.storage.persist()` is not available in the Worker**: it was
  `null` there; the page has `hasPersist: true`. Call persist/estimate from the
  main thread.
- **A second `createSyncAccessHandle` for the same OPFS file succeeded while
  an `OpfsDb` connection was open** in Chromium and Firefox. Do not rely on
  OPFS handles for multi-tab exclusion; use Web Locks/SharedWorker
  coordination and test concurrent access.
- The prototype HTML keeps the worker alive via `window.__offlineWorker`; a
  real worker would also need explicit termination/coordination.

## Observed results: `connectivity.mjs`

- **Chromium:** `setOffline(true)` fired `window:offline` and state moved to
  offline in ~4 ms; page reload while offline loaded the service-worker cached
  shell; `setOffline(false)` fired `window:online` and state returned online in
  ~3 ms. A backend `503` while `navigator.onLine === true` was detected by the
  periodic probe in ~460 ms, and recovery in ~494 ms (probe interval was
  500 ms in the prototype; production would use the existing 30 s poll with
  backoff/immediate probes).
- **Firefox:** offline event fired, offline reload from the service-worker
  shell worked, backend 503 and recovery were detected; however
  `window:online` did **not** fire under Playwright's `setOffline(false)`
  (the periodic probe still detected recovery after ~446 ms). This confirms
  the periodic probe must not depend solely on `online`/`offline` events.
- **WebKit:** all connectivity assertions passed, including the offline
  service-worker reload; service workers work even though OPFS does not in
  this Playwright WebKit build.

## Caveats

- The prototype server uses a 500 ms probe interval so results are fast to
  observe; the application's existing status poll is 30 s. Timing numbers are
  not production measurements.
- The index transfer is uncompressed; a production endpoint could compress
  and/or serve a trimmed client index.
- These experiments do not test real Safari, mobile storage eviction, or
  concurrent multi-tab writes.
