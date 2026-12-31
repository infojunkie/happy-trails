# Configuration

## Requirements

- Node.js 24 or newer (the server uses the built-in `node:sqlite` module).
- `git` available to `npm install`; the Cover Flow component is a pinned GitHub
  dependency (see [.npmrc](../.npmrc)).
- Read access to a PostgreSQL database containing the [`music`](mediaserver.sql) table.
- A writable local directory for the SQLite search index (default
  `$TMPDIR/happy-trails-index`), or `INDEX_DB_DIR=:memory:` to avoid disk
  writes. See [Persistent storage](deployment.md#persistent-storage).
- Optional: Read access to the [`track`](mediaserver.sql) table and a Synology DSM URL for Audio
  Station playback. A DSM service account is optional and used for album covers
  and artwork lookups; users sign in with their own account to play.

## Synology DSM settings

The `.env.example` in this checkout is already configured for the `mediaserver`
database on `localhost`; the password is taken from `~/.pgpass` by
`node-postgres`, so no secret is stored in the file.

The server also reads the workspace-level `../.env`, where the existing
Synology settings live as `DSADDR` / `DSUSER` / `DSPASSWD` (or set `DSM_URL` /
`DSM_USER` / `DSM_PASS` in this app's `.env`):

- `DSM_URL` (or `DSADDR`) is required for user sign-in and playback.
- `DSM_USER` / `DSM_PASS` are an optional service account used for album
  covers and artwork lookups. It needs read access to the music share.
  Users sign in with their own DSM account in the app to play.

Without a DSM URL, the app still runs with generated covers and no Play links.

Index and session storage locations, permissions, and volume layout are covered
in [Persistent storage](deployment.md#persistent-storage).

## Environment variables

All variables are optional; see [`.env.example`](../.env.example).

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | Full libpq URL. If unset, standard `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` apply. |
| `HOST` | `127.0.0.1` | Interface to bind. Use `0.0.0.0` to expose the app on the LAN. |
| `PORT` | `3000` | First HTTP port to try. If it is already in use, the server binds the next free port and logs the actual URL at startup. |
| `PUBLIC_BASE_URL` | — | Canonical origin used in social-card URLs (`og:url`, `og:image`, `<link rel="canonical">`). Must be an absolute `http(s)` origin with no path. When unset, each request's own origin is used, which is fine locally but should be set behind a proxy or tunnel. |
| `TRUST_PROXY` | off | Express `trust proxy` setting. Set it to the reverse proxy's address/CIDR, a preset such as `loopback`, or a hop count when the app sits behind a trusted proxy, so `req.secure` is correct for the session cookie's `Secure` flag. Do not enable it on a directly exposed port. |
| `MUSIC_SCHEMA` | `public` | Schema containing the tables. Must be a plain identifier. |
| `MUSIC_TABLE` | `music` | Table to read. Must be a plain identifier. |
| `TRACK_TABLE` | `track` | Table used to map a music path to an AudioStation cover id. |
| `INDEX_DB_DIR` | `$TMPDIR/happy-trails-index` | Directory for the on-disk SQLite search index. The index is stored as `happy-trails-index.sqlite` and reused across restarts while its fingerprint and build signature are current. Must be writable and on a local filesystem; use a dedicated directory per running instance. Set to `:memory:` to keep the index in RAM (rebuilt every start). See [Persistent storage](deployment.md#persistent-storage). |
| `SESSION_STORE_FILE` | `INDEX_DB_DIR/happy-trails-sessions.json` (none when `INDEX_DB_DIR=:memory:`) | Token-only persisted sign-in sessions for restart recovery. Contains session IDs and DSM token/cookie metadata, never passwords; written atomically with mode 0600. Sessions have no local expiry: Synology decides token validity and login throttling. Set to `:memory:` to disable disk persistence. Protect this file and backups accordingly. |
| `INDEX_BUILD_LOG_FILE` | `INDEX_DB_DIR/happy-trails-index-build.log` | Append-only JSONL diagnostics for index builds: trigger/restore reason, query and SQLite phase timings, row counts, FTS rebuild times, memory/CPU/disk snapshots, and errors. Contains no library contents or credentials. |
| `DSM_URL` | — | Synology DSM base URL; required for user sign-in, in-app playback, and album covers. Falls back to `DSADDR`. |
| `AUDIO_STATION_LINK_ENABLED` | `false` | Enable Audio Station handoff links: modifier/middle-click on Play links, the album dialog's secondary Audio Station link, the error fallback link, and the `/play` routes. Requires a resolved `DSM_FRONTEND_URL` (or `DSM_URL`). The legacy `AUDIO_STATION_FALLBACK_ENABLED` name is accepted when this variable is unset. |
| `SCREEN_WAKE_LOCK_ENABLED` | `true` | Keep the screen awake while the native player is playing or the animated Cover Flow is full screen. Uses the browser Screen Wake Lock API; best-effort and only while the page is visible. Set to `false` to disable. |
| `DSM_FRONTEND_URL` | value of `DSM_URL` | Synology DSM frontend URL for playback redirection. A full http(s) URL is used verbatim; empty falls back to `DSM_URL` / `DSADDR`. Otherwise use `:port` to keep the host the browser used and change only the port (for example `:5001`); path rewriting is not supported. With `:port`, the host must match `DSM_FRONTEND_ALLOWED_ORIGINS`. |
| `DSM_FRONTEND_ALLOWED_ORIGINS` | — | Comma-separated exact origins the app is served from (`scheme://host[:port]`, no path), for example `https://mediatheque.example:8443,https://nas-local:8443`. Required when `DSM_FRONTEND_URL` is `:port`. A request whose `Host` (or `X-Forwarded-Host`, for proxies that rewrite it) matches an entry uses that origin; any other host disables the redirect. The entry's scheme is also used for the redirect, so list the scheme DSM is served under (normally the same as the app). `Origin` and `Referer` are never trusted for this. |
| `DSM_USER` / `DSM_PASS` | — | Optional service account used for album covers, full-resolution original covers, artwork lookups, and shared playlists. It needs read access to the music share. Falls back to `DSUSER` / `DSPASSWD`; playback and personal playlists use each user's own sign-in. |
| `SMART_PLAYLIST_FILE` | `/etc/mt-daapd.playlist` | Shared smart-playlist definitions, used only to display translated queries. Missing or unreadable files are ignored. |
| `SMART_PLAYLIST_FOLDER` | `/volume1/@appdata/AudioStation` | Root AudioStation appdata folder containing `<user_id>/playlists/smart.playlist` for personal smart playlists. The signed-in user's folder is selected by matching their personal smart-playlist names; conflicting definitions are omitted. Missing folders are ignored. |
| `DSM_TLS_REJECT_UNAUTHORIZED` | `false` | Verify the NAS TLS certificate (the stock certificate is self-signed). |
| `DSM_TIMEOUT_MS` | `10000` | Timeout for Synology requests. |
| `COVER_CACHE_TTL_MS` | `86400000` | Server-side cover cache TTL. |
| `COVER_CACHE_ENTRIES` | `500` | Maximum cached covers (LRU); `0` disables the cache. |
| `LIBRARY_CHECK_MS` | `60000` | Delay between checks of the `music` table and the allowlist files for changes; a detected change triggers a silent rebuild whose reasons are logged. When a persisted index is reused, the first check runs immediately at startup, then this interval applies. The next check is scheduled after the previous check and any rebuild finish, so a rebuild longer than this interval delays the next check rather than overlapping it. `LIBRARY_REFRESH_MS` is accepted as a legacy fallback. |
| `PAGE_SIZE` | `48` | Results per page for the Albums and Tracks views and playlist track pages, the default `limit` for API requests that omit it, and the visible Play all queue window. The client reads the effective value from `/api/status`. |
| `MAX_PAGE_SIZE` | `200` | Upper bound for any API `limit`; `PAGE_SIZE` is clamped to it. |
| `COVERFLOW_INTERVAL_MS` | `6000` | Time each album stays visible in the full-screen Cover Flow slideshow, in milliseconds (minimum 500). Exposed to the browser through `/api/status`. |
| `SEARCH_HISTORY_LIMIT` | `50` | Recent searches kept in the browser's localStorage. Set to `0` to disable search history; values above 200 are capped. |
| `ARTIST_SEPARATOR_WORDS` | `feat., com, part., avec, with, et, e, con, vs., mit` | Additional comma-separated words that separate multiple artists; appended to the defaults. Longest words match first; one-letter words match case-sensitively. |
| `ARTIST_ALLOWLIST_FILE` | — | Path to a UTF-8 text file of artist names kept intact, one per line; there are no built-in entries. Blank lines are ignored and a leading `#` is part of the name, so any punctuation is safe. Relative paths resolve from the project root. A missing file is logged as a warning (`allowlistWarnings` in `/api/status`) and treated as empty. |
| `ALBUM_ALLOWLIST_FILE` | — | Path to a UTF-8 text file of raw album titles that must keep a literal ` // ` instead of treating the suffix as a disc label, one per line (for example `Verve Remixed // The Hits`). Blank lines are ignored and relative paths resolve from the project root. Matching ignores case and extra whitespace but preserves punctuation. The file is re-read on each change check and meaningful edits rebuild the index; a missing file is logged as a warning (`allowlistWarnings` in `/api/status`) and treated as empty. |
| `REGION_TAGS` | — | Additional genre tags to classify as countries/regions, separated by a vertical-bar character. ISO country names, macro-regions, and common subnational regions are detected automatically. |
| `SERIES_DENYLIST` | — | Series names that remove an album from all series when found anywhere in its title. Separate entries with a vertical-bar character; matching ignores case, accents, and apostrophes. |
| `SERIES_ALLOWLIST_FILE` | — | Path to a UTF-8 text file of additional series for album titles without `{...}`, one entry per line in the file. Each entry is `Series Name=title substring`; an entry without `=` uses the same text for both. Entries are checked in configured order and only the first match per album is retained; several entries may share a name to aggregate albums. Matching ignores case, accents, and apostrophes. The split is on the last `=`, so a series name may contain `=`. Relative paths resolve from the project root. A missing file is logged as a warning (`allowlistWarnings` in `/api/status`) and treated as empty. |
| `TRACKS_FOLDERS` | — | Folders holding loose tracks, such as covers collections and random-track folders. Entries are `Series Name=folder prefix`, separated by a vertical-bar character; an entry without `=` uses the folder's basename as the series name. Tracks under them stay fully indexed and searchable in Tracks mode and carry that track-only series; the albums they name are hidden from the Albums view, album-mode Play all, and album facet counts. Prefixes cover the whole subtree; trailing slashes are ignored; the first matching folder wins. |
| `IGNORE_FOLDERS` | — | Plain folder prefixes excluded from the index entirely: their files appear nowhere (Albums, Tracks, search, facets, album dialogs, playback), and the change fingerprint ignores them, so edits there do not trigger rebuilds. Subtree prefixes separated by a vertical-bar character; an ignore entry wins when a path matches a `TRACKS_FOLDERS` entry. |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | Per-query statement timeout. |

