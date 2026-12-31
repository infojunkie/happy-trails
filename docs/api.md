# HTTP API

Most endpoints return JSON; cover and artwork endpoints return images or PDFs,
and the `/play` endpoints redirect to DSM or render a small HTML error page.

## `GET /api/about`

Package metadata for Help → **About Happy Trails**, read from the repository's
`package.json` and normalized for the browser: `name`, `version`,
`schemaVersion` (the SQLite search-index schema), `description`, `author` and
`contributors` (each with a name and an optional http(s) URL), `issuesUrl` from
`bugs.url`, and `homepageUrl`. Only `http:`/`https:` links are accepted.

```json
{
  "name": "happy-trails",
  "version": "4.4.0",
  "schemaVersion": 24,
  "description": "Bringing back the joy of discovery into a Synology music collection!",
  "author": { "name": "Karim Ratib", "url": "https://karimratib.me/" },
  "contributors": [
    { "name": "deepseek-v4-flash", "url": "https://platform.deepseek.com/" }
  ],
  "issuesUrl": "https://github.com/infojunkie/happy-trails/issues",
  "homepageUrl": "https://github.com/infojunkie/happy-trails#happy-trails"
}
```

## `GET /api/status`

Index state and library totals. `libraryVersion` identifies the current
snapshot; clients compare it with the version of the data they loaded to decide
whether the Refresh control is enabled. `albumCount` counts albums visible in
the Albums view (loose-track collections are excluded); `trackCount` counts
every indexed track. `pageSize` is the effective `PAGE_SIZE` (clamped by
`MAX_PAGE_SIZE`), which the client uses for paging and the Play all queue
window. `coverflowIntervalMs` is the full-screen Cover Flow album duration.
`lastCheckedAt` and `refreshing` describe the change-detection loop;
`lastChangeReasons` lists why the most recent rebuild or incremental update
was triggered (for example `database changed: 2 added, 1 removed, 5 modified`),
and `allowlistWarnings` lists missing allowlist files.
`playbackEnabled` is true when a DSM URL is
configured, i.e. when users can sign in and use the native Play controls.
`audioStationLinkEnabled` reports whether the optional Audio Station handoff
links/routes are enabled (`AUDIO_STATION_LINK_ENABLED`, off by default).
`screenWakeLockEnabled` controls whether the native player (while playing) or
full-screen animated Cover Flow may hold a screen wake lock. `authenticated`
and `account` report whether this request carries a server session; the
frontend uses them as its session watchdog. Sessions have no local expiry and
are dropped on logout or when Synology rejects the DSM token and renewal
fails.

```json
{
  "ready": true,
  "albumCount": 33356,
  "trackCount": 410089,
  "libraryVersion": 1,
  "lastRefreshed": "2026-11-02T12:00:00.000Z",
  "lastCheckedAt": "2026-11-02T12:00:30.000Z",
  "lastChangeReasons": ["database changed: 2 added, 1 removed, 5 modified"],
  "allowlistWarnings": [],
  "refreshing": false,
  "checkIntervalMs": 60000,
  "pageSize": 48,
  "coverflowIntervalMs": 6000,
  "error": null,
  "playbackEnabled": true,
  "audioStationLinkEnabled": false,
  "screenWakeLockEnabled": true,
  "authenticated": true,
  "account": "alice"
}
```

## `GET /api/genres`

All genres, regions, and series with both their album and track counts. The
client displays `albumCount` in Albums mode and `trackCount` in Tracks mode;
counts are sorted by album count then name. `key` is the normalised value
accepted by the matching filter or used by the series radio list.
`totalAlbums` counts visible albums (loose-track collections are excluded);
`libraryVersion` identifies the snapshot the counts came from.

`albumCount` counts visible albums carrying the tag. `trackCount` counts every
indexed track carrying it: for genres and regions, each track's own tags; for
series, the tracks of albums in that series plus tracks whose `TRACKS_FOLDERS`
folder maps to that name. Track counts include tracks whose album is hidden by
`TRACKS_FOLDERS`, so they match the result of the same filter in Tracks mode.
A facet with `albumCount: 0` (a hidden album or a track-only folder series) is
not rendered in Albums mode.

```json
{
  "totalAlbums": 33356,
  "libraryVersion": 1,
  "genres": [
    { "key": "jazz", "name": "Jazz", "albumCount": 8726, "trackCount": 91234 }
  ],
  "regions": [
    { "key": "ethiopia", "name": "Ethiopia", "albumCount": 42, "trackCount": 511 }
  ],
  "series": [
    { "key": "rock candy", "name": "Rock Candy", "albumCount": 228, "trackCount": 2954 }
  ]
}
```

## `GET /api/albums`

| Parameter | Description |
| --- | --- |
| `q` | Search expression, up to 200 characters. Supports plain keyword phrases and `album:`, `artist:`, `albumartist:`, `track:`, `genre:`, `region:`, `serie:`, and `composer:` fields with quoted phrases, `AND`/`OR`, `NOT(...)`, `=` whole-word terms, and `==` whole-field terms; see [Search syntax](ui.md#search-syntax). Genre and region facets are expressed here too. |
| `sort` | `added` (default), `released`, `artist`, `album`, or `random`. |
| `order` | `desc` (default) or `asc`. Missing years/dates sort last in both directions. Ignored by `random`. |
| `seed` | Unsigned 32-bit shuffle seed for `sort=random` (default `0`); ignored for other sorts. The same seed returns the same order across pages. |
| `offset` | Default `0`. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |

The response's `libraryVersion` is the version of the snapshot used for the
listing; compare it with `/api/status` before deciding to reload.

```json
{
  "total": 8726,
  "offset": 0,
  "limit": 48,
  "libraryVersion": 1,
  "albums": [
    {
      "key": "WyJEYW5hbWEiLCJBcmF0IEtpbG8iXQ",
      "album": "Danama",
      "artist": "Arat Kilo",
      "artists": ["Arat Kilo"],
      "year": 2025,
      "trackCount": 12,
      "duration": 3046,
      "latest": "2026-10-13T19:25:15",
      "genres": ["Jazz", "Funk"],
      "regions": ["Ethiopia", "France"],
      "series": [],
      "comments": ["https://aratkilo.bandcamp.com/album/danama"]
    }
  ]
}
```

`duration` is in seconds. `key` is an opaque base64url value identifying the
`(album, artist)` pair. `series` lists the series/label names the album belongs
to, in index order. `comments` contains the album's distinct non-empty track
comments, deduplicated and sorted; the client renders `http(s)` URLs in them as
external links.

`track:` is also accepted here: it matches track titles and returns the albums
that contain a matching track, using the track index.

## `GET /api/albums/:key`

Returns one album summary by the opaque `key` from the album listing, in the
same shape as an `albums[]` entry. The track list uses it to open the album
dialog without loading the album listing. Returns `404` for an unknown key.

## `GET /api/artists`

Aggregates the albums matched by an album-mode search by their parsed album
artists. Artists are ordered by name; the response is paginated.

| Parameter | Description |
| --- | --- |
| `q` | Search expression, same syntax and limits as `/api/albums`. |
| `offset` | Default `0`. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |

```json
{
  "total": 22,
  "offset": 0,
  "limit": 48,
  "libraryVersion": 1,
  "artists": [
    {
      "name": "The Beatles",
      "albumCount": 5,
      "trackCount": 48
    }
  ]
}
```

`albumCount` counts distinct matching albums credited to the artist;
`trackCount` sums those albums' track counts. Multi-artist credits count toward
every listed artist.

## `GET /api/tracks`

Track-level counterpart to `/api/albums`, used by the Tracks result list.

| Parameter | Description |
| --- | --- |
| `q` | The same search syntax. Bare terms match the track title, artists, composer, the track's own album/source title, the track's own genre/region tags, and album series names. `album:` matches the display album title plus the track's own raw source title; `artist:` matches the track or album artist; `genre:` and `region:` are exact per-track tag filters; `serie:` is an exact album-level filter. |
| `sort` | `added` (default; per-track upload date), `released`, `artist`, `album`, or `random`. |
| `order` | `desc` (default) or `asc`. Ignored by `random`. |
| `seed` | Unsigned 32-bit shuffle seed for `sort=random` (default `0`). |
| `offset` | Default `0`. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |

Each row includes the `music.id` (the id `/play/track/:id` accepts), the visible
`artist` and parsed `artists`, the album artist, the opaque `albumKey` and
merged `album` title, disc/track/duration, and this
track's own `genres`/`regions`/`series` for the pills. `genre:` and `region:` filter by
those track tags; `serie:` matches the album's series or the track's folder
series. Sidebar facet counts are album counts. An empty `q` lists every track.

```json
{
  "total": 410089,
  "offset": 0,
  "limit": 48,
  "libraryVersion": 1,
  "tracks": [
    {
      "id": 3644554,
      "title": "Nahel",
      "artist": "Arat Kilo",
      "artists": ["Arat Kilo"],
      "albumArtist": "Arat Kilo",
      "albumKey": "WyJEYW5hbWEiLCJBcmF0IEtpbG8iXQ",
      "album": "Danama",
      "year": 2025,
      "track": 1,
      "disc": 0,
      "duration": 235,
      "genres": ["Jazz", "Funk"],
      "regions": ["Ethiopia", "France"],
      "series": []
    }
  ]
}
```

## `GET /api/playback/tracks`

Flat, track-level pages for the Play all queue source.

| Parameter | Description |
| --- | --- |
| `mode` | Required. `tracks` returns tracks matching the query per track; `albums` selects matching albums and returns **all** tracks of those albums. |
| `q` | The same search syntax as `/api/albums` or `/api/tracks`. |
| `sort` | `added` (default), `released`, `artist`, `album`, or `random`. In Albums mode the album sort is applied first, then each album's disc/track order; with `random`, albums shuffle and each album's tracks stay in disc/track order. |
| `order` | `desc` (default) or `asc`. Ignored by `random`. |
| `seed` | Unsigned 32-bit shuffle seed for `sort=random` (default `0`); refills reuse it. |
| `offset` | Default `0`. Track-level offset. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |

The response has the same shape as `/api/tracks`: `total`, `offset`, `limit`,
`tracks`, and `libraryVersion`. `total` is always a track count, including in
Albums mode. Unknown modes return `400`. The client uses this endpoint both for
the first Play all page and for later lazy refills; it never materializes the
full result set.

## `GET /api/playlists`

Lists AudioStation playlists without touching the SQLite index. Signed-in
requests use the browser's DSM session and return personal playlists followed
by shared playlists; anonymous requests use the service account and return
shared playlists only.

```json
{
  "personal": [
    {
      "id": "playlist_personal_normal/FIXME",
      "name": "FIXME",
      "library": "personal",
      "type": "normal"
    }
  ],
  "shared": [
    {
      "id": "playlist_shared_smart/bob",
      "name": "Versions - Bob Dylan",
      "library": "shared",
      "type": "smart",
      "query": "composer:\"Bob Dylan\" AND NOT(artist:\"Bob Dylan\")"
    }
  ],
  "pinned": [
    {
      "id": "playlist_shared_normal/boogie",
      "name": "Boogie Nite",
      "library": "shared",
      "type": "normal"
    }
  ]
}
```

`query` is present for smart playlists when a definition is found: shared
definitions in `SMART_PLAYLIST_FILE`, personal definitions in
`<user_id>/playlists/smart.playlist` under `SMART_PLAYLIST_FOLDER`. It uses
the regular search syntax and is intended for display and click-through. Genre
values that the index classifies as countries/regions are translated to
`region:` terms with the same detector. `path` has no index field, so
`path includes "x"` is translated to
`(track:"x" OR album:"x")`.
`pinned` contains the signed-in user's playlist pins in pin order; it is empty
for anonymous requests. Pins are resolved against the returned playlists by
AudioStation id or by their stored path/name. `refresh=1` bypasses the
short-lived playlist and pin caches, which the browser uses for background
refresh. Without a session or a configured service account the endpoint
returns `503`.

## `GET /api/playlists/:id/tracks`

Returns one page of AudioStation playlist tracks, including a `playlist`
summary, `total`, `offset`, `limit`, and `tracks`. Each track carries the
AudioStation song `id`, the matching indexed `musicId` (or `null` when the file
is not in the index), an opaque `albumKey` for the player cover, display
metadata, per-track genres/regions, and the `playable` format flag. Tracks
keep the order stored in the playlist. Playlist ids contain a slash, so they
must be URL-encoded in the path (`playlist_shared_normal%2Fboogie`).

| Parameter | Description |
| --- | --- |
| `offset` | Default `0`. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |
| `refresh` | `1` bypasses the short-lived page cache. |

Personal playlist ids (`playlist_personal_*`) require a signed-in session and
return `401` otherwise. Shared ids use the signed-in user's client when
available, or the service account. Personal smart playlists are requested from
AudioStation's shared library internally, which is how its API resolves them;
they are still reported as personal in the response. Invalid ids return `400`;
unknown playlists return `404`. These reads are live and cached in memory for a
short TTL; no playlist data is written to the index.

## `GET /api/pins`

Returns the signed-in user's AudioStation pins for the Pins mode. Anonymous
requests receive `401`. An optional `q` parameter filters pins whose target
intersects the album search for `q` (including facet terms); `total` is the
filtered count and `allTotal` is the unfiltered pin count.

```json
{
  "total": 3,
  "allTotal": 3,
  "pins": [
    {
      "id": "753",
      "type": "artist",
      "name": "Riverdogs",
      "query": "artist:\"Riverdogs\""
    },
    {
      "id": "651",
      "type": "album",
      "name": "Kind Of Blue",
      "album": { "key": "…", "album": "Kind Of Blue", "artist": "Miles Davis" }
    },
    {
      "id": "660",
      "type": "genre",
      "name": "Rock, USA",
      "query": "genre:\"Rock\" AND region:\"USA\""
    }
  ]
}
```

Only `album`, `artist`, and `genre` pins are returned. Folder, playlist, and
recently-added pins are ignored here; playlist pins are exposed through
`/api/playlists` instead. Album pins include their resolved album summary when
the album is in the index; otherwise they carry a fallback search query.
Artist and genre pins carry a query. Genre pins use the same genre/region split
as the index, so region tags become `region:` terms. With `q`, a resolved
album pin is kept when its album key matches the album search, and
query-based pins are kept when `(q) AND (pin query)` matches at least one
album. `refresh=1` bypasses the pin-list cache.

## `GET /api/albums/:key/tracks`

Returns the tracks of every raw album title merged into the album, ordered by
raw source title, disc, track number, and title. `composer` is the nullable
track-level composer tag, `composers` contains the individual names parsed
from it, and `matches` says whether the track matches the optional `q` search
expression. `sourceLabel` is the trimmed text after a whitespace-preceded
` //` in the track's raw album title when the prefix matches the merged album
title (for example `CD02 1982` from `Radio Nova 25 Ans // CD02 1982`), or
`null` when there is no such label. `discCoverKey` is an opaque key for the
track's raw album source, used with `GET /api/albums/:key/cover?disc=…` to
request that disc's cover; it is `null` when the index shows that the source
shares the album folder/main cover, so the client does not request a duplicate
cover. The raw source title and filesystem path are not returned. `genre` is the raw track genre tag;
`genres` and `regions` split it on commas, slashes (`/`), and plus signs
(`+`), then deduplicate the resulting labels into display names using the same
genre/region classification as the album listing. `key` is the value from
the album listing.

`q` uses the same syntax as `/api/albums`; filtering is evaluated per track, so
`composer:beatles` flags only tracks with a matching composer and
`track:"come together"` flags only matching track titles. `album:` matches the
display album title plus that track's own raw source title, so a multi-disc
raw title can filter to its tracks.

```json
{
  "album": "Danama",
  "artist": "Arat Kilo",
  "tracks": [
    {
      "id": 3644554,
      "title": "Nahel",
      "artist": "Arat Kilo",
      "artists": ["Arat Kilo"],
      "albumArtist": "Arat Kilo",
      "composer": null,
      "composers": [],
      "matches": true,
      "discCoverKey": "c291cmNlLWtleQ",
      "genre": "Jazz, Funk, Ethiopia, France",
      "genres": ["Jazz", "Funk"],
      "regions": ["Ethiopia", "France"],
      "year": 2025,
      "track": 1,
      "disc": 0,
      "sourceLabel": null,
      "duration": 235,
      "bitrate": 873000,
      "frequency": 44100
    }
  ]
}
```

## `GET /api/albums/:key/cover`

Returns the album artwork as `image/jpeg` or `image/png` with
`Cache-Control: private, max-age=86400`. For merged multi-folder albums the
server first looks for a cover file (`Folder.jpg`, `cover.jpg`, `front.jpg`,
and PNG/JPEG variants) in the common parent folder of all source paths; if
found there, that image is streamed from FileStation. Otherwise it falls back
to the AudioStation cover for the representative track. Returns `404` when the
album has no artwork, covers are not configured, or no cover can be resolved;
`400` for an invalid album key.

With `?disc=<discCoverKey>`, returns only the cover file in that raw source's
folder (from the track's `discCoverKey`). If that disc folder has no cover
file, or its cover file is identical to the album cover (same file or same
bytes), the endpoint returns `404` rather than falling back to the album
cover, so the client can omit the disc thumbnail. An empty or invalid `disc`
value returns `400`.

## `GET /api/albums/:key/cover/original`

Streams the full-resolution cover image through FileStation with `Range`
support. It prefers the common parent folder derived from all source paths,
falling back to the representative track's folder when the root has no cover
file. `?disc=<discCoverKey>` streams the cover from that disc's own folder and
does not fall back to the root. Returns `404` when the folder has no recognized
cover file or the album has no representative path; `400` for an invalid key
or empty `disc`. The lightbox falls back to `/api/albums/:key/cover` when this
endpoint returns an error. The configured DSM service account needs FileStation
read access to the music share.

## `GET /api/albums/:key/artworks`

Returns `{ "pdfs": [{ "name": "Artwork.pdf", "label": "Artwork" }, ...] }` for
every PDF found in the album folder and its child folders, recursively. Root
PDFs are listed first, then child PDFs; `name` is the path relative to the
album folder (for example `CD2/Booklet.pdf`). `label` is the filename with its
final extension removed for root PDFs, and `<relative folder> — <label>` for
child PDFs (for example `CD2 1982 — Booklet`). Returns `200` with an empty
array when the album has no folder, no PDFs are found, or DSM is not
configured, and `400` for an invalid album key. The response uses a five-minute
private browser cache.

## `GET /api/albums/:key/artworks/:filename`

Streams the named PDF with `Content-Type: application/pdf` and
`Content-Disposition: inline` (ASCII fallback plus an RFC 5987 filename), so the
browser opens it in its default PDF viewer. `filename` may be a relative path
from the album folder (URL-encoded, for example `CD2%2FBooklet.pdf`) or a bare
filename; traversal-shaped paths (`..`, absolute paths, backslashes) return
`400`. `Range` requests are forwarded to FileStation; a `206` response includes
`Content-Range`. Returns `404` when the PDF is absent or FileStation is not
configured and `502` when Synology fails while opening the file. Files are
relayed as streams, so large booklets are not buffered in memory.

## Session endpoints

`GET /api/session` returns `{ "authenticated": boolean, "account": string | null }`
for the browser's current DSM session.

`POST /api/session/login` accepts JSON `{ "username": "...", "password": "..." }`,
verifies the credentials with Synology, and sets an HttpOnly, persistent
`mw_session` cookie. Returns `{ "authenticated": true, "account": "..." }`.
Incorrect credentials return `401` with an `error` message; 2FA accounts are
rejected. Login failures and throttling are decided by Synology; the app has
no local login backoff or rate limit. Passwords are not written to disk or
echoed back.

`POST /api/session/logout` destroys the server-side session and clears the
cookie. Protected endpoints also clear the cookie and return `401` (or
redirect playback handoffs to sign-in) when Synology rejects the session
token and it cannot be renewed.

## `GET|HEAD /api/stream/:musicId`

Streams one track for the native player. Requires a signed-in `mw_session`.
`musicId` is the track's `music.id`; the server maps it to the Audio Station
song id (`music_<track.id>`) and proxies `AudioStation/stream.cgi`. `Range` and
`If-Range` are forwarded and `206`/`Content-Range`/`Accept-Ranges` are passed
back, so seeking works. Unknown tracks return `404`, an unsigned session `401`,
an out-of-range request `416`, and a DSM failure `502`. Responses are
`Cache-Control: private, max-age=3600`.

## `GET /album/:key` and `GET /playlist/:key`

SPA entry points for shared entity links. They return the app shell as HTML
(`Cache-Control: no-cache`) with per-URL social metadata when the key is
syntactically valid, and an HTML `404` page otherwise. Album keys that no longer
exist return `404` once the library is ready, and personal playlist paths
return `404` unless the owner is signed in. The browser restores the album
dialog or playlist detail from the path; see [Social cards](architecture.md#social-cards).

## `GET /play/:key`

The Audio Station handoff target for album Play links; it is an HTML/redirect
endpoint rather than JSON. It returns `503` unless
`AUDIO_STATION_LINK_ENABLED=true` and a frontend target is configured. If the
browser has no signed-in DSM session, it redirects to
`/?login=1&play=…` (plus `playQuery=…` when filtering is active) so the app can
show the sign-in dialog. Otherwise it queues the album in Audio Station using
that user's session (replacing the web-player queue) and redirects `303` to the
Audio Station app. With a `q` query parameter, only tracks matching that
expression are queued. An invalid key shows an HTML `400` page; a playback
failure shows an HTML error page with a link to Audio Station. This route
changes playback state and is meant to be opened in a browser tab.

## `GET /play/track/:id`

The Audio Station handoff target for per-track Play controls. `id` is the
track's `music.id`. It returns `503` unless `AUDIO_STATION_LINK_ENABLED=true`
and a frontend target is configured, and follows the same sign-in and redirect
flow as the album Play endpoint, but queues only that track in Audio Station.
Signed-out requests redirect to
`/?login=1&playTrack=…`; invalid ids show an HTML `400` page, and playback
failures show the standard HTML error page. This route changes playback state.

Errors use `{ "error": "message" }`. Unknown API routes return `404`;
an album key that cannot be decoded returns `400`; a valid key with no rows
returns `404`. Any other unknown non-API path returns the HTML trail-ends `404`
page.
