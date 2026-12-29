# Architecture and theory of operation

Happy Trails is a read-only browser for a Synology DSM music library stored in
the `mediaserver` PostgreSQL database. The server aggregates the `music` table
into a persistent SQLite search index (albums, tracks, facets, parsed artists
and series, and FTS5 trigram search text), incrementally updates it for
database-only changes, and rebuilds it in a worker for configuration,
allowlist, schema, or unsupported changes detected by the periodic check. The Express
API serves the index, live PostgreSQL album-track queries, and proxies
Synology AudioStation/FileStation data through server-side DSM sessions.

The browser is a vanilla TypeScript single-page app bundled with esbuild. It
keeps browsing state in the URL, renders the album/track/playlist/pin views
from the API, and streams audio through a same-origin range-capable proxy.
Source-code layout, tests, and development workflow are in
[Development](development.md); HTTP endpoints are in [API](api.md); the index
schema and query implementation are in
[SQLite search index](sqlite-index.md).

## Indexing and browsing data flow

- PostgreSQL (`music`, joined with `track` for playback ids) is filtered by
  `IGNORE_FOLDERS` and `FS_ONLINE` rows, aggregated by album, and normalized
  into SQLite tables and FTS indexes. `TRACKS_FOLDERS` hides loose-track albums
  from album-facing views while keeping their tracks searchable. See
  [SQLite search index](sqlite-index.md) for the schema, folding rules, artist
  parsing, query semantics, sorting, and build/publication lifecycle.
- The browser receives filtered, sorted, paginated album/track/artist results
  and facets from `/api/albums`, `/api/tracks`, `/api/artists`, and
  `/api/genres`; `/api/status` carries index state and session/library
  versions. Open pages poll status and light up the Refresh control when the
  loaded library version is stale; see [Change detection and refresh](sqlite-index.md#change-detection-and-refresh).
- The user interface behavior is documented in [User interface](ui.md).

## Album metadata and track lists

### Album metadata

Covers are fetched through the server; the optional cover service account is
never exposed to the browser. Each merged album keeps a representative file
path, and the index also derives the common parent folder of all source paths
(falling back to the representative track's folder when they only share the
music share root). For a box-set whose root folder differs, the server first
looks for a cover file there through FileStation; otherwise it resolves the
representative path to `track.id` — `music.id` uses a different sequence — and
calls the AudioStation cover API with `id=music_<track.id>` and
`output_default=false`, so albums without artwork produce a 404 instead of
Synology's generic image. The UI then keeps the generated gradient cover.
Per-disc covers use the raw source's representative track folder and are
omitted when that folder has no distinct cover file. Cover bytes from
AudioStation are cached in a bounded LRU (`COVER_CACHE_ENTRIES`) and served
with a one-day browser cache; the client requests them lazily as cards become
visible.

Album booklet PDFs use Synology FileStation. The album's common folder is
converted from `/volume1/music/...` to FileStation's `/music/...` namespace,
then listed recursively (`SYNO.FileStation.List` `list`) with bounded depth
and folder count. Every regular file whose name ends in `.pdf`
(case-insensitive) becomes a pill in the album dialog: root PDFs are labelled
with the filename minus the final extension, child PDFs with their relative
subfolder prefix (`CD2 1982 — Booklet`), rooted files first and sorted
naturally. Each pill opens `GET /api/albums/:key/artworks/:filename` with the
relative PDF path, which streams the file through `SYNO.FileStation.Download`
(`mode=open`) and forwards browser range requests, so the browser's own PDF
viewer can open and seek in even very large booklets without buffering them in
server memory. Relative paths are validated (no absolute paths, `.`, `..`, or
backslashes) and the `Content-Disposition` header is sanitized. The folder
listing is cached briefly in memory; empty listings are retried sooner than
non-empty ones. The service account needs read access to the music share.

## Places and map geolocation

### Places and map geolocation

Region tags are the only input to the map geolocation layer. The server
classifies genre tags as regions during index building; the map never parses
album or artist text. Country names and coordinates are generated from
[Natural Earth](https://www.naturalearthdata.com/) (public domain) and
`Intl.DisplayNames` in the catalogue's six languages, then merged with the
manual catalog in
[`src/shared/placeCatalog.ts`](../src/shared/placeCatalog.ts).

Catalog entries add cities, subnational regions, macro-regions, historical
names, spelling variants, and coordinate overrides:

```ts
{
  name: 'Vancouver',
  tier: 'city',
  countryCode: 'CA',
  lat: 49.2827,
  lon: -123.1207,
}
```

`tier` is `city`, `subnational`, `country`, or `macro`; `countryCode` is the ISO
alpha-2 parent/sovereign country. Because the catalog also feeds region-tag
recognition, adding an entry makes that name a region tag (visible in the
Regions facet and `region:` searches) and requires an index rebuild. Manual
entries take priority over the generated country lookup.

The generated assets are committed under `public/map/`: `places.json` maps
folded country names to locations, and `world-110m.geojson` is the compact
basemap. Regenerate them with `npm run build:places` (the script downloads
Natural Earth data and caches it under `node_modules/.cache/`). The app never
fetches map data from a third party at runtime. Map mode renders these assets
with a lazily loaded [Leaflet](https://leafletjs.com) chunk (BSD-2-Clause); its
license is included in the generated third-party notices. Leaflet core does not
ship Equal Earth, so the map registers a small custom `L.CRS` built from the
Equal Earth formulas in
[`src/shared/equalEarth.ts`](../src/shared/equalEarth.ts); no projection plugin
is needed. Map pins group albums by resolved location, fan out co-located
covers, and open the album dialog when a cover is activated.

`npm run audit:places` checks the live library against the catalog and reports
unresolved region tags, city-name candidates, compound tags containing place
names, and catalog entries no longer present. It also skips a small denylist of
genre/people names that are not places (`Americana`, `Berber`, `Turkestan`,
`Roma`). Compound tags containing `/` or `+` are normalized manually in the
track metadata; the audit lists them with their place parts to support that
cleanup.

## Social cards

The server injects per-URL metadata into the SPA shell before sending it, so
link unfurlers see the right title and image without running JavaScript:

- `/album/<key>`: `Album — Artist — Happy Trails`, a description from year,
  track count, and genres, `og:type=music.album`, and the album cover as
  `og:image` (falling back to the bundled `share-default.png` when the album has
  no cover).
- `/?q=…`: the query title, `og:type=website`, and a canonical URL built from
  the known search parameters (transient parameters such as `login` and
  tracking values are dropped). `/?view=pins` uses `Pins — Happy Trails`.
- `/playlist/<key>`: for shared playlists, the resolved playlist name with the
  `— Happy Trails` suffix; generic/personal playlists use
  `Playlist — Happy Trails`. Personal
  playlists are not shareable: anonymous requests (including crawlers) get a
  `404`, and the signed-in owner's page has a generic title with no Open
  Graph/Twitter tags and `noindex`.

All card URLs are absolute. Set `PUBLIC_BASE_URL` to the public origin when the
app runs behind a proxy or tunnel; otherwise the request origin is used.
Syntactically valid album keys that no longer exist return an HTML `404` once
the library is ready; while the index is still building, the page serves
generic metadata so shared links stay usable.

To check cards locally, request the page with a crawler user agent and inspect
the head, for example
`curl -A "facebookexternalhit/1.1" http://localhost:3000/album/<key>`. Real
platform previews require a publicly reachable HTTPS URL, so use
`cloudflared tunnel --url http://localhost:3000` (or ngrok/Tailscale Funnel)
and then the Facebook Sharing Debugger, LinkedIn Post Inspector, Telegram
`@WebpageBot`, or a Slack/Discord/WhatsApp message to yourself. Platforms cache
unfurls, so vary the URL during testing if needed.

## Sign-in, sessions, and playback handoff

Native playback streams a track through `GET /api/stream/:id`, which proxies
Synology's `AudioStation/stream.cgi` with the signed-in user's session. The
browser never receives the DSM token or cookies. Range requests are forwarded,
so the footer player can seek. The footer player, preload/advance logic, queue
editing, and persistence are described in
[Native playback](native-playback.md).

Play controls on album cards, the album dialog, and track rows start native
playback; the queue, stream, and error behavior live in
[Native playback](native-playback.md). When `AUDIO_STATION_LINK_ENABLED=true`
and a frontend target is configured, Ctrl/Cmd-click (or middle-click) on a
Play link opens the Audio Station handoff instead, and the album dialog also
shows a secondary **Audio Station** link and an unplayable track's error-state
link. Audio Station links are disabled by default; the `/play` routes return
`503` while disabled.

Users sign in with their own DSM account from the app's header. The browser
posts the username and password to `POST /api/session/login`; the server
verifies them with `SYNO.API.Auth` and keeps a `DsmClient` for that user in a
session, referenced by an HttpOnly `mw_session` cookie with a long-lived
(400-day) browser lifetime. Sessions have no local idle timeout: Synology
decides token validity, and login failures or throttling are handled by DSM
rather than by app-side limits or backoff. Passwords are never written to
disk or returned to the browser; the in-memory client retains them only so it
can renew an expired DSM token. Session metadata is persisted on disk for
server restarts in a mode-0600 file containing the session ID, account, DSM
URL, and DSM token/cookie/SID — never the password. A restored session reuses
that DSM token; if DSM rejects the token and renewal is impossible, the server
drops the session and the user must sign in again. Signing out removes the
persisted session. If the session disappears while the app is open, the
client clears the signed-in UI; an already-playing stream is allowed to
finish, and the next session-requiring action or stream rejection reopens
sign-in. Accounts with two-factor authentication are not supported.

Play links point at `GET /play/:key` in a new tab. The card Play chips and the
dialog Play button are always rendered. Without a signed-in app session, the
route queues nothing and redirects to `/?login=1&play=…`; the app opens the
sign-in dialog and continues to playback after a successful sign-in. The dialog Play button
follows the **Matching tracks / Show all** toggle: matching mode passes the
current search as `q` and queues only matching tracks, while Show all queues the
whole album. With a session, the route resolves the album's tracks to
AudioStation song ids by joining `music` to `track` on `path`, matching the
normalized album title and effective artist and ordering by raw source title,
disc, and track.
It uses that user's DSM client to replace the Audio Station web-player queue
(`web_player.cgi` `method=updateplaylist`) with those `music_<track.id>` songs
and `play=true`. The existing queue length is read first and passed as
`limit`, so the queue is replaced instead of appended. The update call carries
the session token in an `X-SYNO-TOKEN` header (the query-string form is not
accepted), then the route redirects with `303` to
`<DSM>/?launchApp=SYNO.SDS.AudioStation.Application`.

The queued album belongs to the signed-in DSM user, so the browser must also be
signed into DSM (in that browser) as the same user for Audio Station to show
the queue. Browsers normally do not allow Audio Station to start audio without
a user gesture, so press the player's Play button once if playback does not
start by itself.

## Data notes

- "Latest upload date" uses `date`. `mdate` is the media server's modification
  time, which changes when files or metadata are touched and would make edited
  albums look newly added, so it is not used for the "Added on" sort.
  Both columns are wall-clock `timestamp` values without a zone; they are
  displayed as recorded rather than converted between time zones.
- Tracks with `fs_online = false` are excluded.
- Albums with no `album_artist` fall back to the track artist; albums without an
  artist fall back to `Unknown Artist`; a missing/empty album title becomes
  `(Unknown Album)`.
- Raw genre values are split on commas, slashes, and plus signs before
  indexing, so `Rock/Pop`, `Jazz+Bossa Nova`, and `Jazz/Brazil` become separate
  labels (`Brazil` is then classified as a region). Labels that differ only by
  other punctuation, such as `Bossa Nova. Jazz`, remain separate genres because
  the facets mirror the source labels rather than normalising them. Region
  detection classifies each resulting label individually, so multilingual
  variants such as `Germany`/`Allemagne` can appear as separate region entries.

If the database is unavailable at startup, the HTTP server still starts and
returns an explanatory error; the UI retries automatically and the change
check keeps retrying in the background.

