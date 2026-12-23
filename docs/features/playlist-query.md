# Playlist + query integration

Status: **Proposed** — planning only; no implementation yet.

## Current state

- Search + facet filtering now works in **Albums**, **Tracks**, **Artists**, and **Pins** (Pins was the last thing implemented).
- **Playlists** is still the untouched single-column mode: search field/facets are hidden, `/api/playlists` and `/api/playlists/:id/tracks` ignore `q`, and the header search query is only carried in URL state.

## Proposed Playlists plan

The work naturally splits into two parts.

### 1. Playlist detail (recommended first)

Apply the current search to the tracks inside an opened playlist.

- **API:** `GET /api/playlists/:id/tracks?q=...`. Filter rows using the existing track search grammar (`album:`, `artist:`, `track:`, `composer:`, `genre:`, `region:`, `all`, boolean/`NOT`).
- **Data availability:** `PlaylistTrack` already carries title, artist, album, albumArtist, albumKey, composer, genres, regions, year, track, disc, duration, playable, musicId — enough for the main track fields. Open field questions:
  - `source:` — map it to `album` (best available) or ignore it;
  - `serie:` — currently absent from `PlaylistTrack`; could resolve via `albumKey` against the SQLite index, or be unsupported in playlist context.
- **Where filtering happens:**
  1. **Server-side in the playlist tracks endpoint (recommended):** fetch the playlist pages from AudioStation, filter with a shared matcher, and return matching pages + accurate `total`. Accurate totals require reading the whole playlist once; cache the full playlist/scan server-side (with the existing TTL/refresh semantics). Cost: DSM calls for large playlists; acceptable if cached.
  2. **Client-side:** fetch all playlist pages and filter in the browser. Simpler, no extra API logic, but large playlists fetch entirely and current pagination/Load more needs rework.
  3. **Smart-playlist shortcut:** combine `q` with `playlist.query` and evaluate against the SQLite index in Tracks mode. Cheap, but only works for smart playlists with a translated query, misses unindexed AudioStation tracks, and is approximate. Not sufficient alone for normal playlists.
- **UI/behavior:**
  - Show the search field and active-filter chips in Playlists mode; keep the single-column layout for the list/detail.
  - Playlist hero count becomes matched/total (or the current `Showing X / Y tracks` while unfiltered); empty state `No tracks match this search`.
  - **Load more** paginates over matching tracks.
  - **Play / Play all** should queue only the filtered tracks, and background queue refills need to pass `q` (`playlistQueueDescriptor` / `fetchQueuePage` currently call `api.playlistTracks` without a query).
  - The smart-playlist `playlist.query` control currently replaces `q` and switches to Tracks; with an active search, decide whether it should combine `(current q) AND (playlist.query)`.
- **Facets:** genre/region terms work against `PlaylistTrack` tags; `serie:` would need the album lookup. Facet sidebar visibility in Playlists and what facet counts should mean remain decisions (see below).

### 2. Playlists list

Filtering playlist cards requires defining what “playlist matches search” means:

1. **Name-only** — cheap, applies to playlist names only; structured fields (`artist:`, `composer:`, boolean terms) don’t have meaningful semantics for names.
2. **Content-based** — a playlist matches if any track matches `q`:
   - smart playlists with a translated `query` can be checked cheaply against the SQLite index (`queryTracks(q AND playlist.query)` > 0);
   - normal playlists require fetching all their songs from AudioStation (pagination, caching, possible rate-limit/latency cost); unindexed tracks still have metadata once fetched.
3. **Hybrid** — name or content match.
4. **Defer list filtering** — ship detail filtering first and keep the playlist list unfiltered for now.

If implemented, the Pinned section follows the same rule, sections with zero matches hide, and the summary becomes `Showing N of M playlists`. List card **Play** would also need to decide whether it plays the filtered playlist subset.

## Recommended phasing

1. **Phase 1 — playlist detail:** shared track matcher over `PlaylistTrack`, `q` support in `/api/playlists/:id/tracks` with server-side scan/cache, search field + active-filter chips in Playlists, filtered counts/Load more/Play/Play all, queue `q` support, tests.
2. **Phase 2 — playlists list:** only after choosing name-only vs content-based matching; add smart-playlist query checks and/or AudioStation track scans with caching, filter pinned section, summary counts, decide facet behavior.

## Decisions needed before coding

1. Start with **playlist detail only** (recommended), or list + detail together?
2. Playlist list matching: name-only, content-based, hybrid, or defer?
3. Detail filtering approach: server-side full-scan + cache (recommended), client-side, or smart-query shortcut? What playlist sizes / DSM fetch costs should we tolerate?
4. Map `source:` to album and leave `serie:` unsupported for playlist tracks (or resolve `serie:` via `albumKey`)?
5. Should Play / Play all in a filtered playlist play the filtered subset? (Recommended yes; queue refills carry `q`.)
6. Show facet sidebar in Playlists, or only search field + active-filter chips? If facets are shown, what should their counts represent?
7. Smart-playlist query button with active search: replace `q` (current) or combine `(q) AND (playlist.query)`?
8. Should pinned playlists follow the same list-filter rule?
