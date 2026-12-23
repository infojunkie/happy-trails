# Offline mode

Status: **Partially implemented** — playback outage recovery and reconnect polling are implemented; the cached offline index, offline UI, service worker, and audio cache remain planned.

## Goal

Keep Happy Trails usable when the browser cannot reach the Happy Trails server
("the backend"): for example when the NAS is unreachable, the network is down,
or the server is being restarted.

In offline mode the app should:

- show a clear **offline** state in the header;
- keep serving a **cached snapshot of the search index** so Albums, Tracks,
  Artists, facets, and (where the cached data allows) album details remain
  browsable and searchable read-only;
- **keep playback robust through backend outages**: keep playing buffered
  audio, prefetch the current/next tracks into a browser cache, continue
  already-cached tracks while the backend is unavailable, and resume
  interrupted playback after reconnection or sign-in;
- **grey out actions that genuinely require the backend**: uncached playback,
  Audio Station links, Playlists, Pins, sign-in/session, Refresh/library
  reload, artwork downloads, and similar (active/buffered/cached playback
  remains available);
- detect connectivity with both the **periodic status job** and the browser's
  `online`/`offline` events, and recover automatically when the backend
  returns.

Out of scope:

- Streaming or playing tracks that were not already buffered or cached when
  the backend became unavailable.
- Offline access to personal or DSM data (playlists, pins, sessions,
  credentials). These are never cached.
- Any writes; the app is read-only (apart from local caches and player
  state).

## How the app works today

- The Express server ([`src/server/app.ts`](../../src/server/app.ts)) serves
  the static client from `public/` and the JSON API under `/api`.
- The search data lives in a server-side SQLite database
  ([`src/server/sqlite.ts`](../../src/server/sqlite.ts)) built from PostgreSQL.
  The browser is a thin client: every listing, facet, search, artist, track
  page, and album summary is an HTTP request.
- Album dialog track rows come from PostgreSQL live
  (`GET /api/albums/:key/tracks`, `loadTracks` in
  [`src/server/db.ts`](../../src/server/db.ts)), not from the SQLite index.
  Most fields exist in the index; `bitrate`/`frequency` do not.
- Covers and artwork are fetched from DSM/artwork endpoints
  (`/api/albums/:key/cover`, `/cover/original`, `/artworks…`). The client
  already falls back to generated gradient/initials placeholders when a cover
  image fails ([`src/client/cover.ts`](../../src/client/cover.ts)).
- Playlists and Pins are live AudioStation data
  (`src/server/playlists.ts`, `src/server/pins.ts`); sessions/playback talk to
  DSM (`src/server/dsm.ts`, `src/server/playback.ts`). None of these live in
  the SQLite index.
- **Connectivity handling today:** the client polls `/api/status` every 30 s
  ([`STATUS_POLL_MS`](../../src/client/main.ts), `pollStatus()`), skips hidden
  tabs, retries failed probes with backoff (2 s up to 30 s), and probes on
  `online`/`offline`, focus, and visibility events. Live mode timers quietly
  refresh Playlists/Pins. There is no shared offline state machine, header
  offline indicator, or cached offline data source yet.
- **Player resilience today:** active playback continues from the browser's
  buffered audio while the backend is unreachable, and interrupted playback
  preserves the queue/position and resumes after reconnection or sign-in
  (`tests/ui/server-restart.spec.ts` covers a server outage/restart with a
  slow stream). Only the browser's partial read-ahead is buffered per
  `<audio>` element; the second audio element prefetches the next track only
  partially, and there is no full-track audio cache yet.
- There is no service worker or web app manifest in `public/`, and no
  IndexedDB/SQLite in the browser. `localStorage` only stores view preferences,
  search history, and the player queue.
- The client bundler is esbuild
  ([`scripts/build-client.mjs`](../../scripts/build-client.mjs)); adding a Web
  Worker entry point or WASM asset requires extending the build (and the
  generated third-party notices if a new dependency is added).

## Proposed design

### 1. Connectivity state and detection

Introduce one client-side connectivity state machine shared by every module
(helpers and API adapter), for example:

- `online` — a recent backend probe succeeded;
- `offline` — the browser is offline or the backend probe failed at the
  network/timeout level;
- `degraded` (optional) — the server is reachable but returns HTTP 5xx/503
  (e.g. server up, database down). This is not "offline" for the network
  indicator, but data views may still need a retry/error state.

Detection uses both requested mechanisms:

1. **Periodic job:** reuse/extend the existing 30 s status poll. Make the probe
   a small, cheap request (prefer a minimal endpoint such as `GET
   /api/health` or `HEAD /api/status` over full status parsing) with a fetch
   timeout and abort; never overlap probes; back off while offline (e.g.
   capped at 30–60 s) and reset on success. Probe immediately when the tab
   becomes visible (`visibilitychange`) rather than returning early for a
   hidden document.
2. **Browser network events:** `window.addEventListener('online' | 'offline')`
   — an `offline` event marks the client offline immediately; an `online`
   event triggers an immediate backend probe because `navigator.onLine` only
   means a network interface exists (the NAS/backend can still be unreachable).

When state changes:

- **online → offline:** mark the global state offline, abort/downgrade
  in-flight background traffic (status/live-refresh/pins/playlists), route
  cacheable data requests to the local index worker, grey out backend-only
  controls, and show the header offline icon.
- **offline → online:** hide the icon, re-enable controls, resume normal
  polling and live refreshes, compare the server `libraryVersion` /
  `build_signature` with the cached snapshot, and start a background re-sync
  if needed. Data views that were served from cache can reload from the
  server (or wait for the user to refresh the snapshot).
- Initial boot uses the same state: probe first (or use the SW-cached shell
  plus cached index) instead of unconditionally hitting `/api/session` and
  `/api/library` and failing. A request failure caused by offline state should
  not produce the generic header error banner on every action.

### 2. Header offline icon

- Add an offline indicator in the header controls near the stats/Refresh/session
  area: an icon (e.g. cloud-off) plus a short `Offline` label on desktop and
  icon-only on narrow viewports.
- Hidden while online; visible whenever the connectivity state is offline.
- Accessible semantics: live status region (`role="status"` /
  `aria-live="polite"`), `aria-label` and `title` describing the state, e.g.
  “Offline — showing cached library indexed 2026-…”; click triggers an
  immediate connectivity probe/retry. If no cached index is available, the
  tooltip/state says so.
- Keep it distinct from the existing transient error banner. The Refresh
  button and other backend controls are disabled or hidden while offline
  rather than competing with the indicator.
- The header layout must accommodate the icon on desktop, tablet, and mobile
  widths without wrapping breakage.

### 3. Caching the index (Web Worker)

The backend SQLite index is the natural offline dataset: it already contains
everything needed for Albums, Tracks, Artists, facets, sorting, and album
summaries, and preserves the exact search semantics (FTS5 trigram, folding,
ranks).

#### Storage and query engine options

1. **SQLite WASM + OPFS in a dedicated Web Worker (recommended).**
   - Server streams its persisted SQLite file to the browser; the worker saves
     it to the Origin Private File System (OPFS) (or another browser-local
     store) and opens it with a browser SQLite build (`sqlite3` WASM).
   - Same database schema and query SQL as the server; no duplicated search
     semantics.
   - Requirements to verify: WASM build must include FTS5 with the `trigram`
     tokenizer, `json_each`, `STRICT` tables, and custom function support for
     `random_rank(id, seed)`; OPFS synchronous access handles are
     worker-only, which fits the worker design. Cross-browser support
     (especially Safari/iOS) and storage quota must be tested; fall back to an
     in-memory load or disable caching when OPFS is unavailable.
   - A dedicated worker keeps downloads/queries off the main thread and owns
     the database connection. Add a worker entry point to the esbuild build
     and notices if SQLite WASM is added.
2. **Client snapshot (compact JSON / binary) in IndexedDB with a JS query
   engine.**
   - Smaller/no WASM dependency, but requires reimplementing folding, trigram
     substring search, FTS behavior, facets, ranks, and pagination; high
     memory/CPU risk for ~400k tracks at 410k-track scale.
3. **Service Worker API response cache only.**
   - Caches the app shell and previously issued API responses; simple, but
     cannot answer new searches/sorts/filters offline and goes stale quickly.
   - Useful as a fallback/phase 0 but not a full offline mode.
4. **Server-generated compact client index (separate schema/file).**
   - Could trim columns/FTS payload for smaller downloads, but requires a
     second build artifact and a browser query implementation; defer unless
     full index size/quota is prohibitive.

#### Server download/metadata endpoints

- Add `GET /api/index`: streams the current persisted index file with
  `Content-Length`, an `ETag` (for example derived from `libraryVersion` +
  `build_signature`/`fingerprint` + schema version), and conditional `If-None-Match`
  → `304` to avoid re-downloads. Support `Range`/resume if needed later.
- Add `GET /api/index/meta` (or expose the fields in `/api/status`): schema
  version, library version, build signature/fingerprint, `builtAt`, album/track
  counts, and byte size. The client stores these alongside the cached file for
  validation and freshness display.
- Stream from a stable open file descriptor or snapshot so a concurrent
  server rebuild/rename cannot produce a mixed file; the same old/new file
  semantics as the index publication path apply. `INDEX_DB_DIR=:memory:`
  cannot serve a file — offline caching is unavailable in that mode (or would
  need an export/backup endpoint).
- The index is the same public library data already returned by `/api/albums`
  and friends; no user-specific data is included. The endpoint remains
  same-origin; cache headers should avoid stale intermediaries.

#### Download, cache lifecycle, and validation

- The worker downloads the file by streaming `response.body` into OPFS,
  reporting progress to the main thread; main-thread memory is not used for
  the whole file. Abortable if the user cancels or goes offline.
- Store a cache manifest (IndexedDB/localStorage or a metadata row/file)
  containing the index metadata, download time, and storage location. Keep
  versioned files (e.g. `index-<version>-<signature>.sqlite`) and switch
  atomically to the new one only after validating it by opening and reading
  its `meta` row; delete the old file after a successful swap.
- **Invalidation:** reject/re-download the cache when the schema version,
  build signature, or app build changes (a browser query layer must not open
  an incompatible schema). When the server is online and `/api/status` shows a
  newer `libraryVersion`, download the replacement in the background while the
  old cache keeps answering; if offline with an incompatible cache, show the
  no-cache state until online again.
- **Storage UX:** the reference index is ~373–436 MB on disk. Ask
  `navigator.storage.persist()` / show `estimate()` quota usage, handle
  `QuotaExceededError`, provide a clear/clear-and-disable control, and decide
  whether caching is automatic on first online visit or explicit opt-in with
  size/progress. Do not cache in private browsing when storage is ephemeral
  without warning. Multiple tabs need coordination (SharedWorker or a lock) so
  only one writer/connection owns the OPFS file.
- **Covers/artwork:** generated placeholders continue to work offline; actual
  cover images fail harmlessly. Optionally cache viewed cover responses in
  Cache Storage; original covers and artwork PDFs remain unavailable.

#### Offline API adapter

Route the existing client API calls through a small adapter
([`src/client/api.ts`](../../src/client/api.ts)) so views keep working with
minimal changes:

- When online: existing HTTP calls.
- When offline with a valid cached index: answer cacheable endpoints from the
  worker (Albums, Tracks, Artists, Genres/facets, single album summary,
  `albumForKey`/source albums/series keys). The worker runs the same SQL
  predicates/sorts/pagination and returns `libraryVersion` from the cached
  index metadata.
- Offline-unavailable endpoints (playlists, pins, uncached playback stream,
  covers, artwork, session mutations) fail with a typed offline error, and
  their UI is greyed out before calling. Cached audio playback is served
  locally as described in section 7; uncached streams still require the
  backend.
- **Album dialog:** `GET /api/albums/:key/tracks` is live PostgreSQL data, not
  part of the current index. Options: (a) reconstruct most track rows from the
  cached index (`tracks`, `album_sources`, album metadata) and omit fields the
  index does not store (`bitrate`, `frequency`), accepting that some fields
  differ; (b) cache per-album track responses on demand in the worker/IDB; or
  (c) disable the detailed track list offline in the first phase. The plan
  should pick one explicitly (see open questions).
- The worker needs the server's query builders/search semantics. The current
  SQLite query layer is in Node-oriented `sqlite.ts` using `node:sqlite`;
  factor browser-neutral SQL/query helpers (folding is already in
  `src/shared/text.ts`) or duplicate the small query layer behind a parity
  test suite. `random_rank` must be registered in the WASM connection.

### 4. Greying out UI that requires the backend

Represent offline state centrally (e.g. `document.body.classList` /
`data-connectivity="offline"` plus helper checks) and mark each control.
Use real `disabled`/`aria-disabled` semantics and tooltips (“Requires a
connection to Happy Trails”), not just opacity, so keyboard/screen-reader
users understand why a control is unavailable.

| Surface | Offline behavior |
| --- | --- |
| Search, facets, sort, Albums/Tracks/Artists listings, pagination, album summary, album dialog (if cache-reconstructed), comments from cached index | **Enabled** using cached index; disabled/notice if no cache exists |
| Refresh / library reload button, live background refresh, status-driven reloads | Disabled; status polling continues only as a connectivity probe |
| Play buttons, Play all, album/track Play, native player transport/stream, Audio Station fallback links | Active, buffered, or cached playback stays usable; transport remains enabled for the current/queued cached tracks. Uncached Play actions and Audio Station links are disabled with an offline explanation; attempting to stream an uncached track fails with a clear notice. If the connection drops mid-playback, keep playing buffered/cached audio; if it runs out, keep metadata/queue/position and resume on reconnect (section 7). |
| Playlists tab/list/detail/pinned playlists, Pins tab/cards, personal data | Greyed/disabled; if that mode was active when connectivity dropped, switch to Albums/Tracks using the cached index or show an offline unavailable panel. |
| Sign in / session / login dialog | Greyed/disabled; offline is treated as signed out (no credentials/auth calls). Active/buffered/cached player playback remains available; the player queue stays intact and visible where cached playback is allowed (see open questions). |
| Album covers/artwork/PDF/original-cover lightbox | Placeholder covers remain; backend image/PDF actions disabled or fail to placeholder; optional cached covers could stay enabled |
| Share search/playlist links | Local clipboard URL generation works without a backend, but opening the link needs the server; decide whether to keep share enabled with a note or grey it out |
| About/Help/keyboard shortcuts | Available from the cached shell |

Also:

- Offline requests routed to the worker must not produce the red/header error
  banner for every action; show a single offline state/notice.
- If the user starts offline without any cached index, show an empty
  “Offline — no cached library” state with retry, and disable the data views;
  keep the offline icon visible.
- The player queue (stored in `localStorage`) remains intact across offline
  periods; offline does not clear it, and active/cached playback is never
  stopped just because the rest of the UI transitions to offline/signed-out.
- Deep links: `/album/<key>` can be reopened offline from cached data when
  available; `/playlist/...` cannot (backend-only).

### 5. Service Worker / app shell

To make offline mode survive a reload or a fresh launch, the static app shell
must be cached too:

- Add a service worker that caches `index.html`, `styles.css`, client bundle
  chunks, icons/assets (and map assets needed by already-loaded views).
- Navigation requests fall back to the cached app shell when offline; do not
  serve the shell for `/api/*` requests (let the API adapter/worker handle
  those). Intercepting `/api/stream/:musicId` Range requests is the deliberate
  exception, handled by the audio cache/retry layer in section 7.
- Version caches by app build; activate/cleanup old caches carefully; a
  new deployment should not mix an old shell with a new API/index schema.
- Service workers require HTTPS (or localhost); the NAS deployment behind a
  reverse proxy should be verified. If the SW is unavailable, the current tab
  can still use the offline worker until reloaded; document that limitation.
- `about` package data can be embedded/cached with the shell if `/api/about`
  is unavailable offline.

### 6. Recovery and sync

- An `online` event or successful periodic probe transitions the app back to
  online: remove the offline class/icon, re-enable controls, cancel offline
  backoff, and resume the normal status/live-refresh timers.
- Compare the cached index metadata with the server's current
  `libraryVersion`/build signature; if changed, download and swap a new index
  in the background, show progress/“updating cached library”, and optionally
  refresh the current unfiltered view.
- Retry the failed current view operation (if any) once connectivity returns;
  do not lose the current search/filter/mode or scroll position.
- Player recovery follows the same connectivity transitions: keep
  buffered/cached playback running, resume any interrupted current track when
  the server/session is available again, and use cached audio for the current
  or next track when available.
- Keep the cached index available if a re-download or validation fails; only
  replace it after the new file validates.

### 7. Audio caching and playback continuity

The goal is to preserve playback as long as feasible across server outages,
restarts, and offline periods, while the rest of the UI may react differently
(sign-out, offline indicator, greyed controls, error notices). Audio caching
is explicit here because the first offline-mode draft excluded it.

**Layering:**

1. **Browser buffer and pending resume (already present).**
   - The active `<audio>` element keeps playing what it has buffered; the
     second element prefetches the next track as far as the browser allows.
   - On connection loss, the player preserves the queue, current track,
     position, and pending-resume intent. It resumes after the server and
     session are usable again (automatically on reconnect when the session is
     still valid, or after sign-in when a server restart could not restore the session).
   - Keep this behavior independent from offline/session UI state. A server
     restart that cannot restore a valid DSM token/session still requires
     sign-in before uncached streaming can continue; token-only session
     persistence is handled by the backend session store, not this plan.

2. **Full-track prefetch/cache (primary audio-caching extension).**
   - Start native streaming immediately for low latency, while a background
     fetch downloads the **entire current track** from `/api/stream/:musicId`
     into browser storage (Cache Storage response, or OPFS/IndexedDB with a
     manifest; avoid holding whole tracks on the main JS heap).
   - Once the current track is playing, prefetch the **next queued track** in
     full. Keep the window bounded (current + next by default; optional LRU
     budget), cancel/retarget on queue replacement, removal, or reorder, and
     skip unplayable or oversized tracks.
   - Cache entries are keyed by track identity plus library/stream
     validation metadata (for example musicId + index/library signature, or
     response ETag/Last-Modified when available) so stale audio is not reused
     after the library changes.
   - If the live stream fails (including a fatal media error from a proxy
     502/503) and a complete cached copy exists for the current track, switch
     the audio source to the cached copy (Blob/object URL) at the saved
     position, preserving rate/volume/mute. A cached next track can be played
     directly without a network request. If the current prefetch is incomplete,
     preserve the pending-resume state and continue/retry the fetch when the
     backend is available again.
   - Respect storage quota and user expectations: enforce per-track and total
     cache limits with LRU eviction, honor `navigator.storage.persist()`/
     `estimate()`, handle `QuotaExceededError`, skip caching in private or
     ephemeral storage when appropriate, and provide a cache-size/clear
     control. Audio cache contains library content (not credentials), but
     should follow a documented clear-on-sign-out/privacy policy.
   - Surface prefetch/cache state subtly if useful (e.g. cached/uncached
     indicator in the player/queue), but never block playback waiting for a
     cache download unless the user opts into download-before-play.

3. **Service Worker audio Range retry/cache (later layer).**
   - Intercept `/api/stream/:musicId` media requests from `<audio>` (the
     explicit exception to the SW `/api/*` bypass) to retry upstream Range
     requests with backoff while the backend is briefly unreachable, and to
     serve complete or contiguous cached ranges locally when available.
   - Correct Range semantics are mandatory: preserve `Range`, respond `206`
     with matching `Content-Range`/`Content-Length`/`Accept-Ranges`, support
     `HEAD`, slice cached bytes accurately, and abort upstream work when the
     browser cancels a request. Never answer a Range request with an
     unrelated `200`.
   - This layer shields the media element from transient backend/proxy errors
     while it still has buffered data, reducing fatal `MediaError` aborts. It
     cannot conjure unbuffered/uncached bytes; a long outage still pauses
     playback when both buffer and cache run out.
   - Service worker interception has the same HTTPS/localhost requirement as
     the offline shell; browsers without a service worker fall back to the
     player's pending-resume and full-track cache behavior.

**Offline/session interaction:**

- Playing already-buffered or cached audio is allowed while the backend is
  unavailable; uncached playback and new backend actions require connectivity
  and a valid session.
- The player queue, current track, and position survive UI sign-out/offline
  transitions; if the user signs back in or reconnects, pending playback
  resumes without losing the queue.
- A 401 from a server whose restored session/token is no longer valid must
  not trigger infinite stream retries: stop retrying, preserve pending resume,
  and let sign-in/reconnect resume.
- The cache is not a substitute for server-side sessions; never cache
  credentials or signed URLs in a way that bypasses session expiry.

## Corner cases and open decisions

- **What “offline” means:** browser network down vs backend server down vs
  server reachable but PostgreSQL/DSM unavailable. `navigator.onLine` is only
  a hint; the probe result is authoritative. Decide how a reachable-but-503
  server is represented (degraded banner vs offline mode).
- **Service worker scope:** offline reloads/deep links need a service worker
  and HTTPS; no-SW browsers still benefit within the open tab. Registration
  and cache updates across deployments need care.
- **Index size/quota:** ~400 MB is substantial on mobile and may be evicted;
  `navigator.storage.persist()` may be denied. Consider opt-in, download
  progress, storage usage display, compressed transfer, and a later compact
  client index if needed. `INDEX_DB_DIR=:memory:` servers have no file to
  download.
- **SQLite WASM compatibility:** confirm FTS5 `trigram`, `json_each`, `STRICT`,
  and custom `random_rank` UDF support in the chosen WASM build; verify
  cross-browser OPFS support and fallback behavior. Bundling a new WASM
  dependency affects client build size and notices.
- **Query parity:** server SQLite uses Node `DatabaseSync` and server-side
  config/parsing (`parseArtists`, `tracksFolders`, `genre/region/series`
  classification). Offline worker queries must produce the same results as
  the server for the cached snapshot; factor shared query code or add
  equivalence tests. The cached index already embeds config-derived data;
  query logic uses only columns/tables and a small set of runtime config
  (e.g. `random_rank`).
- **Album dialog offline:** reconstruct track rows from the cached index
  (missing `bitrate`/`frequency`, and check comment/`matches` behavior) vs
  cache album track responses on demand vs disable the detail offline.
- **Playback and audio cache policy:** existing buffered/cached playback
  should continue when offline; uncached streams need the backend. Decide the
  cache window (current+next vs larger LRU), whether cached tracks can play
  while the UI is treated as signed out, and how explicit sign-out/clear-cache
  affects cached audio. Decide whether switching from a failed live stream to
  a cached copy may incur a small seek/reload gap or should prefetch before
  playback starts.
- **Audio cache storage:** choose Cache Storage vs OPFS/IndexedDB vs
  memory-backed Blob; define max track size/total cache budget, LRU eviction,
  invalidation with library changes, metered-network behavior, private
  browsing, and multi-tab prefetch coordination. Full FLAC tracks can be large
  and compete with the ~400 MB index cache for quota.
- **Service Worker audio handling:** verify HTTPS deployment, Range/206
  correctness, retry/backoff limits, `401`/session-loss behavior, serving
  partial versus complete cached ranges, and coexistence with the app-shell
  cache and offline API adapter.
- **Resume intent across reloads:** queue/position are persisted in
  `localStorage`, but pending-resume intent currently lives in page memory;
  decide whether to persist a small playback/resume marker across reloads.
- **Greying choices:** define whether share URL generation, audio-station
  links, artwork/cover lightboxes, and smart-playlist query controls remain
  usable offline; make disabled controls keyboard/screen-reader accessible.
- **Player queue:** local queue survives offline; buffered/cached playback
  stays usable, while uncached transport requires connectivity; restored
  queue after reload needs sign-in when online unless playback can be served
  from cached audio under the chosen signed-out policy.
- **Sync/update races:** downloading while the server rebuilds (stream a
  stable file), schema/build signature changes while offline, partial
  downloads, corrupted cache, multiple tabs accessing one OPFS file, and index
  version rollback/staleness.
- **Session/privacy:** offline/restarted server is treated as signed out;
  never cache playlist/pin data or credentials; define whether cached audio
  is cleared on logout, and how offline playback interacts with the signed-out
  UI; cached library metadata is public but cached audio is still library
  content. Persisting server sessions across restart is outside this plan.
- **Offline covers:** placeholders work automatically; optional cover caching
  could improve visuals but adds another cache lifecycle.
- **Boot/URL state:** preserve search/facets/mode/album dialog across the
  offline transition; `/playlist/...` and missing cached album keys need a
  clear offline fallback.

## Suggested phases

1. **Connectivity state + UI:** shared state machine, `online`/`offline`
   events, periodic probe with timeout/backoff, header offline icon,
   disable/grey backend-only controls, offline-aware boot/error handling, and
   an offline empty state when no cached index exists.
2. **App shell PWA:** service worker for static assets/navigation fallback
   with build-versioned caches and safe API bypass.
3. **Cached index worker:** server `/api/index` + metadata/ETag endpoints,
   browser worker with SQLite WASM/OPFS download/validation/lifecycle, and
   offline API adapter for Albums, Tracks, Artists, facets, and album summaries
   with server/worker query parity tests.
4. **Offline album details and polish:** album dialog track reconstruction
   (or cached album track responses), cover placeholder/cache policy, cache
   update/sync UX, storage/quota handling, and multi-tab coordination.
5. **Audio prefetch/cache for playback continuity:** cache full current/next
   tracks (Cache Storage or OPFS/IndexedDB manifest), bounded/LRU size and
   invalidation, cached fallback switching/position preservation, clear-on-sign-out
   policy, optional cache status, and tests for backend-off playback and
   restart/reconnect resume.
6. **Service Worker audio Range retry/caching:** intercept `/api/stream/*`
   Range requests, retry upstream requests with backoff while backend is
   briefly unavailable, serve complete/contiguous cached ranges with correct
   206 headers, preserve `401`/pending-resume behavior, and fall back cleanly
   where service workers are unavailable.
7. **Optional:** compact/compressed client index, wider queue-window prefetch,
   or persistent resume-intent across reloads if requirements demand it.

## Test plan

- **Connectivity unit tests:** state transitions for `online`/`offline`
  events, probe timeout/network error/HTTP 5xx, backoff/reset, visibility
  changes, no overlapping probes, and re-enable/resync on reconnect.
- **Worker/query parity:** run the offline worker’s queries against a fixture
  index and compare results (albums, tracks, artists, facets, sorting,
  pagination, album summaries) with the server implementation; cover search
  parsing, folding, `random_rank`, FTS5 trigram, short-term fallback, and
  schema/build validation.
- **Cache lifecycle:** download/stream to OPFS, progress, abort, corrupt/partial
  file rejection, metadata validation, atomic swap, old-file cleanup,
  incompatible schema/build signature, quota failure, `:memory:` server
  response, and concurrent tab access.
- **Server endpoints:** `GET /api/index` ETag/304/`Content-Length`, streaming
  during a library rebuild/swap, metadata endpoint, and no private data.
- **Browser/Playwright offline scenarios:** `context.setOffline(true)` after
  cache warm-up; reload/deep link via service worker; cached browsing/search
  works; offline icon appears; uncached Play actions, Playlists, Pins,
  sign-in, Refresh, artwork/PDF controls are disabled/greyed; buffered/cached
  playback continues and the player queue remains; reconnect (`setOffline(false)`
  / `online` event / server responds again) hides the icon, re-enables
  controls, detects a newer index, and retries the current view. Also test
  offline with no cache, server 5xx/degraded, and cache-download interrupted
  by disconnect.
- **Audio cache and playback continuity:** prefetch current/next tracks into
  Cache Storage/OPFS; verify cache hits play while the backend is stopped and
  server sockets/requests fail; verify the current track switches to a cached
  copy at the saved position after a fatal stream error; verify an incomplete
  prefetch falls back to pending resume; abort/retarget prefetch on queue
  changes; test large/unplayable/quota-exceeded tracks, LRU eviction,
  library-version invalidation, clear-on-sign-out, and multi-tab prefetch.
- **Service Worker audio Range behavior:** serve correct 206/Content-Range
  slices and HEAD responses from cached bytes; retry upstream Range requests
  through transient backend/proxy outages with backoff; stop on 401/session
  loss and preserve pending resume; verify cancellation/abort; verify SW
  unavailable fallback and that non-stream `/api/*` requests still bypass the
  shell cache.
- **Cross-browser/storage:** Chromium, Firefox, WebKit, mobile viewport/header
  layout, OPFS availability, storage quota/eviction, and service worker
  update behavior.
- **Performance:** download time, local query latency (albums/tracks/facets at
  ~410k tracks), worker/main-thread responsiveness, and browser storage use.

## Prototype findings

Validated in [`scripts/prototypes/offline-mode/`](../../scripts/prototypes/offline-mode/)
(see its [README](../../scripts/prototypes/offline-mode/README.md) for commands
and full numbers). The experiments used the local 408,161-track index (schema
18, 438,845,440 bytes), SQLite Wasm 3.55.0-build1, and Playwright 1.65.0.

- **SQLite Wasm compatibility:** FTS5 with the `trigram` tokenizer,
  `json_each`, `STRICT` tables, and registered scalar functions (`random_rank`)
  all work; representative query results matched `node:sqlite` exactly.
- **OPFS and headers:** streaming the 438.8 MB index into OPFS in a worker took
  ~2.6 s in Chromium and opening took ~8 ms; a same-context reload reused the
  cached file. SQLite Wasm OPFS requires `Cross-Origin-Opener-Policy:
  same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. The app has
  no external cross-origin assets today, so enforcing those headers looks
  feasible, but hidden cross-origin embeds and the share pages need auditing.
  WebKit in Playwright failed `navigator.storage.getDirectory()` with an
  `UnknownError` in both page and worker, so `OpfsDb` is unavailable there;
  provide a fallback or unsupported-cache state and verify real Safari/iOS
  separately.
- **Performance risk:** browser Wasm queries were 20–150× slower than native
  `node:sqlite` on the 408k-track index. Album FTS took ~77 ms (Chromium) /
  ~94 ms (Firefox) vs ~1 ms native; a broad track FTS query took ~6.4 s /
  ~1.1 s vs ~41 ms; a `json_each` genre filter took ~6.2 s / ~1.6 s vs
  ~123 ms; `random_rank` full scan/sort took ~1.6 s / ~1.4 s vs ~82 ms. Album
  searches and top facets stay usable, but broad Tracks-mode queries need a
  reduced client index, normalized tag/precomputed data, or an explicitly
  limited offline scope.
- **Storage API caveats:** `navigator.storage.persist()` was unavailable in
  the worker (available on the page), so call persist/estimate from the main
  thread. A second `createSyncAccessHandle` for the same OPFS file succeeded
  while an `OpfsDb` connection was open in Chromium and Firefox; do not rely
  on OPFS handles for multi-tab exclusion.
- **Connectivity:** `window` `offline`/`online` events and the periodic probe
  work; a service-worker cached shell reloaded successfully while offline in
  Chromium, Firefox, and WebKit. Firefox did not fire `window:online` under
  Playwright `setOffline(false)` while the periodic probe still detected
  recovery, confirming that the probe is authoritative and browser events are
  hints.

## Open questions

1. Scope/priority: cached browsing/search, offline album dialog track lists,
   cached covers, audio prefetch/cache, and Service Worker audio Range retry
   are now in scope; which of these ship in the first phase vs later phases?
2. Cache engine: SQLite WASM + OPFS (full index) vs a trimmed client snapshot
   vs API/Service Worker response cache? Is a ~400 MB browser cache and a new
   WASM dependency acceptable across target browsers/devices?
3. When/how is the index cached: automatic background download after first
   online load, or explicit opt-in with size, progress, and storage controls
   (`navigator.storage.persist()`)?
4. Which exact controls should be greyed vs merely unavailable on click? In
   particular: share URLs, smart-playlist query buttons, cover lightbox/artwork,
   and player transport when offline mid-playback (proposed: active/buffered/
   cached transport remains enabled; uncached Play actions greyed).
5. Album dialog offline: reconstruct from cached index (missing
   `bitrate`/`frequency`), cache per-album track responses, or disable the
   detailed tracks offline?
6. Connectivity model: reuse `/api/status` vs add `/api/health`; how to treat
   a reachable server returning 5xx/503; polling interval/backoff while offline
   and hidden tabs; whether `navigator.onLine` alone can shorten the probe.
7. Service worker/PWA: is an installable PWA/offline shell required, or is
   open-tab offline support sufficient? Is HTTPS guaranteed in deployment?
8. Multi-tab behavior and OPFS locking: per-tab worker vs SharedWorker; who
   owns updates/fetches?
9. Cache update policy: redownload on every `libraryVersion` change vs
   periodic/prompted updates; how to handle app updates with a new schema
   while offline?
10. Do we need a trimmed/compressed client index, and if so which fields/FTS
    columns can be omitted without changing search semantics?
11. Audio cache policy: cache only current + next tracks or a larger LRU
    window? What size limits and clear-on-sign-out/metered-network rules apply,
    and is cached playback allowed while the UI is signed out/offline?
12. Audio storage and Service Worker: Cache Storage vs OPFS/IndexedDB, how
    partial prefetches are handled, and whether Service Worker Range retry
    ships with the first audio-cache phase or as a follow-up.
