# Happy Trails

A small, read-only web app for browsing and searching the music library of the Synology
`mediaserver` PostgreSQL database. A SQLite search index is built from the source
database to create search facets that are surfaced through a full-text query interface and
facet filters. The album display retrieves album cover, booklet, comments and other metadata
from the Synology API. The app also signs in Synology users and plays albums and
tracks natively in the browser, with the Synology Audio Station web app kept as an
optional fallback. See [docs/native-playback.md](docs/native-playback.md) for the
design and current status.

- **Backend:** Node.js + Express + `pg` + the built-in `node:sqlite` module, written in TypeScript.
- **Frontend:** vanilla TypeScript (no framework), compiled to ES modules.
- No database migrations and no write queries.

## Features

![Screenshot of albums grid](docs/screenshot-albums.png)

![Screenshot of albums cover flow](docs/screenshot-coverflow.png)

![Screenshot of albums map](docs/screenshot-map.png)

![Screenshot of album detail](docs/screenshot-album.png)

![Screenshot of track listing with playback](docs/screenshot-tracks.png)

- Album grid sorted by latest upload date (`MAX(date)`).
- Tracks stored under `TRACKS_FOLDERS` prefixes (covers collections,
  random-track folders, …) stay fully searchable in Tracks mode and carry the
  configured track-only series name, but the albums they name do not appear in
  the Albums view or its facet counts.
- Folders listed in `IGNORE_FOLDERS` are not indexed at all: their tracks
  never appear in Albums, Tracks, search, facet counts, album dialogs, or
  playback, and changes there do not trigger an index rebuild.
- Multi-CD albums whose titles differ only by a whitespace-separated
  ` // <disc label>` suffix are merged into one album; the original titles
  (including the labels) remain searchable.
- An **Albums / Tracks / Artists / Playlists / Pins** switch in the header
  changes the result list; Pins is shown only while signed in. Track results
  are compact rows with album artwork, title, clickable artist names, a
  composer line when the tag exists, album name, the track's own
  genre/region pills, duration, and (when signed in) a per-track Play control
  after the duration. The mode is stored in the URL (`view=tracks`,
  `view=artists`, `view=playlists`, `view=pins`) and in browser history.
- **Artists** is always available and aggregates the albums matched by the
  current search by parsed album artist identity, sorted A–Z with Load more.
  It shows album-sized cards with the artist name, album/track counts, and a
  Play action, including single-artist and empty results. Clicking a card
  appends `albumartist:"<name>"` to the current search (wrapped in parentheses
  when needed) and switches back to Albums; Play queues the current search
  combined with the album artist. The card's album and track counts match the
  results of applying that `albumartist:` filter to the current search.
  Clicking a card whose album artist is already a top-level constraint in the
  current search leaves the query unchanged instead of duplicating the
  `albumartist:` term. `artist:` remains the broader credit search that also
  matches track-level artists and guests.
- Clicking the header title or icon returns to the default Albums listing:
  the query and facet selections are cleared, the mode switches back to
  Albums, the album view resets to the grid (and saves that as the view
  preference), all sidebar filter sections collapse, and the sort resets to
  Added on + Descending. The reset is a history entry so Back returns to the
  previous view.
- **Playlists** are read live from Synology AudioStation; they are not added
  to the SQLite search index. Signed-in users see their personal playlists
  first, then shared playlists; signed-out visitors see shared playlists
  through the optional DSM service account. Cards show the name, ownership,
  and a **Play** action that starts the playlist queue. Opening a playlist
  shows its tracks in album-style rows with the album name in its own column,
  clickable artist and composer links (running their search and switching to
  Albums), a composer line when the tag exists, a **Play** action after the
  duration, a **Load more** pager, and a `Showing X / Y tracks` count beside
  the playlist title. Clicking an album name opens its album dialog, or shows
  an error when the album is not in the index. While the playlist list is
  visible, it quietly refreshes in the
  background every minute and when the page becomes visible again; an open
  playlist detail is left alone to avoid disrupting the track list. Smart
  playlists show their translated query as a clickable control that fills the
  header search box and switches to Tracks mode. Shared definitions come from
  `SMART_PLAYLIST_FILE`; personal definitions come from
  `<user_id>/playlists/smart.playlist` under `SMART_PLAYLIST_FOLDER`.
  AudioStation's internal
  `__SYNO_AUDIO_SHARED_SONGS__` playlist is always hidden. Signed-in
  users also get a top **Pinned** playlist section; pinned playlists are
  removed from the My/Shared sections below it.
- **Pins** is a signed-in-only result mode. It reads the user's AudioStation
  pins and shows albums, artists, and genres in one album-card grid in pin
  order. Search, active-filter chips, and the facet sidebar work in Pins mode
  (sort is hidden): a pin is shown when its target intersects the current
  search, including `genre:`/`region:`/`serie:` facet terms, evaluated in
  album space. Album pins use the standard album card and open the album
  dialog with the current search applied to its tracks (including the
  matching/all tracks selector). Artist and genre pins run their translated
  search in Albums mode, combined with the current search as
  `(current) AND (pin query)`, and have a **Play** action that queues the
  combined query. The summary shows `Showing N of M pins` while filtered.
  The visible Pins list quietly refreshes every minute, when the page becomes
  visible again, and when the library index version changes. Genre pins use
  the same genre/region classification as the index. Folder, playlist, and
  recently-added pins are not shown in Pins; playlist pins appear only in the
  Playlists tab. Search pins are not
  supported because AudioStation does not currently expose that pin type.
- **Native playback** in a fixed footer player with play/pause, restart,
  previous/next, an interactive seek bar, elapsed/remaining time, cover and
  metadata, volume/mute, keyboard shortcuts, OS media-session controls
  (metadata, artwork, timeline, and media keys), and a play queue. While
  playing, the player holds a best-effort screen wake lock (when
  `SCREEN_WAKE_LOCK_ENABLED` is on and the browser allows it), which keeps the
  page from being hidden at a track boundary on Android. Play controls are
  always shown; clicking one while signed out opens the sign-in dialog and
  continues to playback after a successful login. The footer appears once a
  session is established and playback starts. Its metadata line has clickable
  artist names (one per parsed artist; the search switches to Albums when
  invoked from Playlists) and a clickable album name that opens the album
  dialog; queue rows remain plain text. Album Play starts the paged
  album queue from track 1 and reads **Play**. A track Play in the album
  dialog, playlist detail, or Tracks results replaces the queue with that
  view's paged queue — the album, the playlist, or the matching results — and
  starts playing at the clicked track. When the clicked track is beyond the
  first page, the page containing it is fetched and the queue starts there,
  keeping the page's earlier tracks as history. Album/playlist Play and track
  clicks queue at most `PAGE_SIZE` tracks and refill lazily as playback
  advances. Replacement always starts playing immediately. Every queue change
  shows a transient toast at the bottom of the screen,
  above the player bar and any open dialog, naming the album, playlist,
  artist, pin, or Play all context;
  it clears itself after four seconds and repeated actions reuse the same
  toast. The
  queue supports
  removing, reordering, clearing, and click-to-play, keeps the playing row
  scrolled into view (centered where possible) as tracks change, advances
  automatically with a preloaded next track, and survives a page reload paused
  (the restored queue
  appears after sign-in). Tracks whose format the browser cannot decode are
  marked with an unsupported-format warning and can use the Audio Station
  fallback when `AUDIO_STATION_LINK_ENABLED` is on. Playback failures appear in the sticky header error banner and stop
  on the failed track instead of skipping ahead; an unreachable server is
  reported as a connection error. Clicking the album-dialog cover or the
  player-footer cover opens a
  full-size lightbox; the X button, Escape, or the dark backdrop dismisses it.
  The lightbox uses the album folder's original cover image when available and
  falls back to Audio Station's 480px cover otherwise.
- **Play all** beside the result count starts a lazily refilled queue from the
  current search results. In Albums mode it queues every track of every
  matching album; in Tracks mode it queues the matching tracks. The visible
  queue stays at `PAGE_SIZE` items (48 by default), fetching more from the
  original query as playback
  advances and dropping played history at each refill. Album and playlist
  Play use the same paged window. The source keeps its own
  query, sort, and mode even if the visible search changes, and survives a page
  reload until another Play action replaces it.
- A **view switch** at the right of the results header offers **Grid**,
  **Cover Flow**, and **World map** album layouts, one icon per mode. Cover
  Flow adds a 3D carousel with drag, wheel, and arrow-key navigation,
  reflections, and click/Enter activation that opens the album dialog. The
  caption below the flow matches the grid: the album title opens the dialog
  and each artist name runs an artist search. In full screen the covers scale
  up to the largest size the component's viewport fit allows (32% of the width
  or 57% of the height). Its **Full screen** button starts an automatic
  slideshow: each album stays for `COVERFLOW_INTERVAL_MS`, later result pages
  load before the current album ends, and the query loops back to the first
  album after the last. Opening an
  album pauses the slideshow; closing the dialog resumes it. Exiting
  full-screen stops it. The choice is remembered in
  `localStorage` (`happy-trails.album-view`) and recorded in the URL as
  `layout=coverflow` or `layout=map` (grid is the unparameterized default), so
  Back/Forward restore it; the switch is hidden in Tracks mode.
- **World map** plots the current page on an offline Natural Earth basemap in
  the Equal Earth projection, with countries tinted by a deterministic pastel
  palette. Albums are
  grouped by place and shown as fanned cover pins; clicking a cover opens the
  album dialog. An album with several disjoint regions appears at each when no
  region filter is active; with a region filter, it is pinned only in the
  selected region(s). **Load more** appends the next page's pins. The map can
  be made full-screen, where the rendered world scales to fill the larger
  viewport and returns to its previous scale when full-screen is exited.
  If the map data fails to load, a Retry action reloads both the country
  lookup and the basemap. Albums without a resolved region appear in a collapsible
  **Not on the map** section beneath the filters in the left sidebar; unmapped
  tags are called out there, while albums with no region tag are listed
  without an extra label.
- Long genre/region lists end in a clickable **+N more** pill in album cards,
  the album dialog, and track rows. It expands the list to every tag and
  switches to **Show less** to collapse it again. Album cards and track rows
  also show their series/label pills after the genre/region pills; clicking
  one activates that series facet, adding `serie:"<name>"` to the current
  query instead of replacing it.
- Genre facet with facet search and multi-select. Counts follow the result
  mode: number of albums in Albums mode, number of tracks in Tracks mode. Each
  selection adds a `genre:"<name>"` term to the search bar.
- Country and region tags in the genre column (Brazil, France, Corsica,
  Catalonia, …) are detected and exposed as a separate **Regions** facet, with
  their own filter. Selections add `region:"<name>"` terms. The genre facet
  contains only non-location tags.
- A **Series** facet lists braced series names, names from `SERIES_ALLOWLIST_FILE`, and
  track-only folder series with album or track counts, ordered by occurrence.
  Series are identified by their display name, so several allowlist substrings
  mapping to the same name aggregate into one facet row. Track-only folder
  series have `albumCount = 0` and therefore appear in Tracks mode only. It is
  a checkbox list: each selection adds `serie:"<name>"` to the search bar
  joined with `OR` (a match-any selection), and Clear removes them.
- Genre and region facets each have **Match any** / **Match all** modes. Any
  joins the selected terms with `OR` in the search bar; All joins them with
  `AND`. The two facet groups are combined with `AND`.
- Active-filter pills mirror the query's **top-level `AND` clauses**, one pill
  per clause. Deleting a pill removes only that clause and re-derives the facet
  checkboxes from the remaining query; `Clear all` clears the query and facets.
  Facet changes append or replace their own facet clause instead of discarding
  unrelated search terms, and a top-level `OR` group stays one pill. Pill labels
  drop redundant doubled parentheses and parentheses around a single term, while
  the underlying query keeps the original grouping.
- Genre, region, and series sections are collapsible and start collapsed;
  toggling one does not affect the others. Each list shows about seven rows by
  default, and **Show all** expands it to roughly three times that height.
- Free-text album/artist/track search with case-, accent-, ligature-, and
  punctuation-insensitive matching (`Soren` finds `Søren`, `caetera` finds
  `cætera`, `Bjork` finds `Björk`, `Therapy` finds `Therapy?`, `M` finds
  `-M-`). Whitespace is still a word separator, so `The Beatles` and
  `TheBeatles` remain different. Track-level artists are searchable through
  `artist:` in both modes. The search box is compact: desktop keeps the applied
  query in an editable field, while phones show only a magnifier button.
  Clicking, tapping, or focusing it opens a search dialog, and typing in the
  focused field opens the dialog with the edit carried over at the caret. The
  dialog submits on Enter or the phone keyboard's Go/Search key, and Escape,
  the backdrop, or the close button discard an unsubmitted draft. The dialog is
  full-width on phones and spans from the brand to the search box over the
  header row on desktop, with a footer summarizing the recognized fields and
  operators. The field names there are clickable: clicking one inserts
  `field:` before the first plain term (outside any quotes, ignoring
  parentheses and operators), or appends it to the end with the caret ready
  when every term is already fielded.
- Fielded search syntax: `album:"abbey road" artist:beatles`,
  `track:"come together"`, `genre:"Jazz" region:"Brazil"`, `composer:jobim`,
  `serie:"Rock Candy"`, `source:"Bonus Tracks"`, combined with `AND`, `OR`,
  `NOT(...)`, implicit AND, and parentheses. Prefix a value with `=` for a
  whole-word match (`=road`, `="abbey road"`, `artist:=beatles`,
  `album:="abbey road"`); it composes with `AND`/`OR`/`NOT` and does not
  match substrings inside longer words. `NOT(...)` excludes a
  parenthesized expression and requires the parentheses, so a literal word
  `NOT` stays searchable. Quoted values are matched as contiguous
  phrases. A query made only of plain keywords is treated as one phrase; use
  `AND` to combine independent words. The `?` button beside the search control
  opens a collapsible **Help** dialog with **Keyboard shortcuts**, **Search
  syntax**, and **About Happy Trails** sections, including clickable examples,
  the package version with the index schema version (for example
  `4.19.0 · schema 21`), package author/contributor links, and a
  bug/feedback link.
- Recent searches: the search dialog remembers the last
  `SEARCH_HISTORY_LIMIT` explicit searches (default 50) in the browser's
  localStorage. `↑` recalls older entries and `↓` moves newer; `↓` past the
  newest restores the draft that was in the input. Dialog submissions,
  artist/composer links, help examples, and filter chips are remembered;
  facet selections and Back/Forward restores are not.
- Keyboard shortcuts: `/` opens the search dialog and `?` opens the help
  dialog. In the search dialog, `↑`/`↓` browse recent searches. With the
  player open, `Space` toggles playback, `←`/`→` seek,
  `Shift`+`←`/`→` skip tracks, `↑`/`↓` adjust volume, `M` mutes, and `R`
  restarts the current track. The help dialog lists these plus the Cover Flow
  and map keys.
- Album and artist names are search shortcuts in cards and in the album dialog;
  genre tags add a `genre:"<name>"` term and region tags add a
  `region:"<name>"` term everywhere. Name links clear facet selections, while
  tag chips add to them.
- Multi-artist values are parsed into individual artists, including
  comma-separated lists; a configurable allowlist keeps names such as
  `Earth, Wind & Fire` together. Each detected name is its own
  `artist:"<name>"` search link in cards, the dialog header, and track artist
  lines.
- The server checks for database and allowlist-file changes every 60 seconds
  by default and rebuilds the snapshot when needed. The rebuild reasons are
  logged and exposed as `lastChangeReasons` in `/api/status`. The header
  **Refresh** control enables when a newer snapshot is available and reloads
  the current view; it never triggers a rebuild itself.
- A two-section **Sort** menu: **Sort by** (Added on, Released on, Artist
  name, Album name, Random) and **Order** (Ascending / Descending), each with a
  check mark on the active choice. Changing one preserves the other. The
  default is Added on + Descending. Missing years and track dates always sort
  last. **Random** hides the Order section and uses a seed stored in the URL
  (`sort=random&seed=…`), so Load more, Back/Forward, shared links, and Play all
  keep the same shuffle; selecting Random again reshuffles.
- Album dialog with the full track list and duration. Each track's Play
  control follows its duration. Composer tags appear as a separate italic
  **Composer** line whenever the tag exists; each composer name is a link that
  runs a top-level search. When a track has genre or region tags beyond the set shared
  by every track in the album, those specific tags appear as clickable pills
  under the track title, while the album header keeps the full union. When a
  search narrows the tracks, the dialog defaults to matching tracks and offers
  a **Matching tracks / Show all** toggle; if every track matches, the toggle
  is omitted. If no single track satisfies the whole query (for example an
  album-level match assembled from different tracks’ artists or composers),
  tracks matching any positive query term are included as matching; when at
  least one track matches the full query, only those full matches are marked.
  Album Play follows the current toggle state. Merged multi-CD albums group
  tracks under their original disc labels, since disc numbers frequently
  collide across the source titles.
- The album dialog header shows a pill for each series the album belongs to,
  on the same wrapping row as the genre/region tags, after the regions.
  Clicking a pill activates the series facet, adding `serie:"<name>"` to the
  current search.
- Track comments are aggregated across an album's tracks, deduplicated, and
  shown in the album dialog header above the tag and series pills. Absolute
  `http(s)` URLs inside comments are clickable and open in a new tab.
- Album covers from Synology AudioStation, proxied and cached by the server.
  Albums without covers keep the generated gradient/initials cover.
- A pill for every PDF in the album folder (for example **Artwork** and
  **Booklet**), labelled with the filename minus its extension. The server
  lists the folder through Synology FileStation and streams each PDF to the
  browser, which opens it with its normal PDF viewer.
- Sign in with your own Synology account, then **Play** streams albums and
  tracks in the in-app footer player. When `AUDIO_STATION_LINK_ENABLED=true`,
  the Audio Station handoff is also available (modifier/middle-click Play,
  the album dialog link, error fallback, and `/play` routes). Play controls
  are always visible; when signed out, clicking one opens the sign-in dialog
  and continues to playback after a successful login.
- Shareable URL state. Searches and filters stay in the query string
  (`?q=genre%3A%22Jazz%22+region%3A%22France%22&sort=artist&order=asc&view=tracks`);
  an open album is `/album/<key>` and a playlist detail is `/playlist/<key>`.
  Facet selections are encoded as `genre:` / `region:` / `serie:` terms in `q`,
  and `view=tracks` selects the track list.
- Share controls for the current search (results toolbar), album dialogs, and
  public playlist details. The Web Share API is used when available; otherwise
  the canonical link is copied to the clipboard. Personal playlists and pins
  are not shareable.
- Browser Back/Forward replays searches, filters, sorts, and album dialogs.
  Opening an album records a history entry; closing it consumes that entry, and
  Forward reopens it.
- Light/dark colour schemes, keyboard navigation, `/` opens the search dialog.
- Responsive layout for narrow screens, with an icon-only search control and a
  full-width search sheet on phones.

## Requirements

- Node.js 24 or newer (the server uses the built-in `node:sqlite` module).
- `git` available to `npm install`; the Cover Flow component is a pinned GitHub
  dependency (see [.npmrc](.npmrc)).
- Read access to a PostgreSQL database containing the [`music`](docs/mediaserver.sql) table.
- A writable local directory for the SQLite search index (default
  `$TMPDIR/happy-trails-index`), or `INDEX_DB_DIR=:memory:` to avoid disk
  writes. See [Index storage](#index-storage).
- Optional: Read access to the [`track`](docs/mediaserver.sql) table and a Synology DSM URL for Audio
  Station playback. A DSM service account is optional and used for album covers
  and artwork lookups; users sign in with their own account to play.

## Quick start

```bash
cd happy-trails
npm install
cp .env.example .env   # then edit the connection settings
npm run build
npm start
```

Open <http://127.0.0.1:3000>.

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

The search index is written to `$TMPDIR/happy-trails-index` by default. Set
`INDEX_DB_DIR` to a stable local directory in `.env`, or use
`INDEX_DB_DIR=:memory:`; see [Index storage](#index-storage).

For development, run the client bundler, the TypeScript typecheck watcher, and
the server with auto-restart:

```bash
npm run dev
```

`npm run dev` runs esbuild in watch mode, rebuilds `public/client/main.js` and
`main.css`, type-checks the client, and restarts the API with `tsx watch`.
Other useful scripts:

| Script | Purpose |
| --- | --- |
| `npm run build` | Build server (`dist/`) and the client bundle (`public/client/`) |
| `npm run build:places` | Regenerate the map country lookup and world basemap from Natural Earth |
| `npm run audit:places` | Audit live region tags against the place catalog (requires database access) |
| `npm run audit:artists` | Audit raw artist tags against a Discogs artists dump and atomically overwrite `ARTIST_ALLOWLIST_FILE` (requires database access) |
| `npm run typecheck` | Type-check both targets without emitting |
| `npm start` | Run the built server |
| `npm run dev` | Watch client, typecheck, and server |

## Docker

Build the image (the app, server, and compiled client are all included; `.env`
is deliberately **not** baked into it):

```bash
docker build -t happy-trails .
```

If Docker's embedded DNS is unreliable on the build host, build with
`docker build --network=host -t happy-trails .`.

Run it with the environment file mounted read-only:

```bash
docker run --rm -p 3000:3000 \
  -v happy-trails-index:/data \
  -v "$PWD/.env:/app/.env:ro" \
  -v "$HOME/.pgpass:/home/node/.pgpass:ro" \
  happy-trails
```

Open <http://localhost:3000>.

The `/data` volume holds the persistent SQLite search index; the image sets
`INDEX_DB_DIR=/data/index` and runs as the unprivileged `node` user. See
[Index storage](#index-storage) for named volumes, host bind mounts, and the
`:memory:` alternative.

If the allowlists are used, mount the directory containing them read-only at
`/config` and point the server at the mounted paths, for example
`-v "$PWD:/config:ro" -e ARTIST_ALLOWLIST_FILE=/config/artist-allowlist.txt
-e SERIES_ALLOWLIST_FILE=/config/series-allowlist.txt`. Mounting the directory
(rather than each file) keeps replacement/atomic-save edits visible to the
container.

### NAS helper script

The script is expected to sit outside the `happy-trails/` directory that holds
the application files, with release archives beside the script:

```text
happy-trails.sh
happy-trails-4.21.0.tar.gz
happy-trails/
  happy-trails.env.txt
  artist-allowlist.txt
  series-allowlist.txt
  index/
```

`happy-trails.sh` runs with host networking and never builds an image. Unless
`HAPPY_TRAILS_IMAGE` is set, it locates the newest
`happy-trails-X.Y.Z.tar.gz` beside the script, imports it with
`docker load -i`, and runs the resulting `happy-trails:vX.Y.Z` image. If no
archive exists it falls back to the newest local image: `happy-trails:latest`
first, otherwise the highest `happy-trails:vX.Y.Z` tag. Set
`HAPPY_TRAILS_IMAGE` to run a specific image without loading an archive:

```bash
./happy-trails.sh
```

It mounts `happy-trails/happy-trails.env.txt` as `/app/.env`, mounts the
whole `happy-trails/` directory read-only at `/config` (the server is pointed
at `/config/artist-allowlist.txt` and `/config/series-allowlist.txt` when
those files exist), persists the index in `happy-trails/index` (created
automatically), and mounts the default smart-playlist locations read-only:

- `/etc/mt-daapd.playlist`
- `/volume1/@appdata/AudioStation`

Override the smart-playlist paths with `HAPPY_TRAILS_SMART_PLAYLIST_FILE` and
`HAPPY_TRAILS_SMART_PLAYLIST_FOLDER`. The container is named `happy-trails`;
override that with `HAPPY_TRAILS_CONTAINER`, the index directory with
`HAPPY_TRAILS_DATA_DIR`, or the env file with `HAPPY_TRAILS_ENV_FILE`. Missing
smart-playlist paths are skipped with a warning. The container runs as UID
1000, so `happy-trails/index` must be writable by that user (for example,
`sudo chown -R 1000:1000 happy-trails/index`).

Notes:

- The mounted `.env` is read from `/app/.env`. The container forces
  `HOST=0.0.0.0` and defaults `PORT=3000`, overriding those values in `.env`;
  override the port with `-e PORT=8080` and map `-p 8080:8080`.
- Port fallback is meant for local runs. In a container the published `-p`
  mapping and the health check target the configured `PORT`; if the server
  falls back inside the container, that port is not reachable from the host
  and the health check fails. Make sure the container's `PORT` is free.
- `~/.pgpass` is not part of the image. Either mount it as shown above, or put
  `PGPASSWORD` / `DATABASE_URL` in the mounted `.env`.
- The mounted `.env` must be readable by the container's `node` user (UID
  1000); mode `644` is sufficient. The same applies to a mounted `.pgpass` if
  the host user does not have UID 1000.
- The image runs as the unprivileged `node` user and health-checks
  `/api/status`. The HTTP server starts immediately; `/api/status` reports
  `ready:false` while the first index builds, and data endpoints return `503`
  until it is ready.
- The index volume must be writable by UID 1000. A named volume mounted at
  `/data` inherits the image's ownership; a host bind mount needs its directory
  owned by UID 1000.

## Index storage

The search index is a SQLite database built from PostgreSQL and written to
`INDEX_DB_DIR`, which defaults to `$TMPDIR/happy-trails-index` (usually
`/tmp/happy-trails-index`). It is stored as a single stable file,
`happy-trails-index.sqlite`, and is **reused on the next start** when it is
complete and its stored metadata still matches the current schema version and
build-affecting configuration.

On startup the server opens the persisted file, validates its schema version,
build signature, and fingerprint, and starts serving it immediately. The normal
change checker then runs once right away (and on the usual interval): if the
`music` table changed while the server was down, the index is rebuilt in the
background. The build signature covers the schema version and build-affecting
configuration (folders, series lists, artist parsing, region tags, table
names), so `.env` and allowlist edits trigger a rebuild instead of reusing
stale results. Source-code changes are deliberately not part of the signature:
bump `SCHEMA_VERSION` when a build-logic change alters the indexed output.
Missing, partial, or incompatible files are rebuilt from scratch. With `INDEX_DB_DIR=:memory:` the
index is rebuilt every start because it cannot be persisted.

In file-backed mode the build runs in a **worker thread**: the main thread
keeps serving the previous index (or `503` on the very first build) while the
worker reads PostgreSQL and writes a temporary file. A successful build is
published by atomically renaming it over `happy-trails-index.sqlite`. On
shutdown the connection is closed and the file is left in place; only stale
temporary/build files are removed by the next startup sweep. `:memory:` mode
builds in the main thread because an in-memory SQLite database cannot be
handed to another thread.

`INDEX_DB_DIR=:memory:` keeps the index in the Node process instead. That uses
more memory and needs no writable directory; it is useful for development,
small libraries, or a container without a writable volume.

Use a **local filesystem** directory. Do not place it on an SMB/NFS share:
SQLite relies on POSIX locking and local file semantics. Mount or provide the
**containing directory**, never a single `.sqlite` file — the app replaces the
file on every rebuild.

Disk usage is about 350–400 MB for a 410k-track library, and roughly double
that during a rebuild while the old and new files coexist. Leave 1–2 GB free.

### Non-Docker

The default writes to `$TMPDIR/happy-trails-index`. To choose a stable
location:

```bash
mkdir -p /var/lib/happy-trails/index
chmod 700 /var/lib/happy-trails/index
INDEX_DB_DIR=/var/lib/happy-trails/index npm start
```

For the in-memory behavior:

```bash
INDEX_DB_DIR=:memory: npm start
```

The directory must be writable by the user running the server. The startup
sweep deletes stale `happy-trails-index-*` build files but keeps the persistent
`happy-trails-index.sqlite`, so use a **dedicated directory per running
instance**; do not point two live servers at the same directory.

### Docker

The image creates `/data/index`, gives it to the `node` user, and sets
`INDEX_DB_DIR=/data/index`. Mount a volume at `/data` so the index does not
land on the container's writable layer:

```bash
docker run --rm -p 3000:3000 \
  -v happy-trails-index:/data \
  -v "$PWD/.env:/app/.env:ro" \
  -v "$HOME/.pgpass:/home/node/.pgpass:ro" \
  happy-trails
```

A named volume is the least surprising option; Docker manages its ownership,
and it can be removed with `docker volume rm` (Compose prefixes the volume name
with the project). The index survives container restarts and is reused until
the database, code, or configuration changes.

To keep the file on a specific host directory (for example an SSD volume), use
a bind mount. The host directory must be writable by UID 1000:

```bash
sudo mkdir -p /volume1/docker/happy-trails/index
sudo chown -R 1000:1000 /volume1/docker/happy-trails
docker run --rm -p 3000:3000 \
  -v /volume1/docker/happy-trails:/data \
  -v "$PWD/.env:/app/.env:ro" \
  happy-trails
```

Compose:

```yaml
services:
  happy-trails:
    image: happy-trails
    ports: ["3000:3000"]
    env_file: .env
    volumes:
      - happy-trails-index:/data

volumes:
  happy-trails-index:
```

Notes:

- Mount the directory (`/data` or `/data/index`), never a single
  `index.sqlite` file.
- Do **not** use a `tmpfs` mount if you want the memory savings; a tmpfs index
  is an in-memory database with extra steps. Use `INDEX_DB_DIR=:memory:` if
  you want RAM instead of disk.
- Keep the volume on a local disk. Avoid network-backed volume plugins and
  SMB/NFS bind mounts.
- The index is **persistent**. Mounting a volume lets the server reuse
  `happy-trails-index.sqlite` across restarts; it rebuilds from PostgreSQL only
  when the change checker detects new data or the build-affecting configuration
  changes. Without a volume, the index is rebuilt after every container
  replacement.
- Use one running instance per index directory. The startup sweep removes
  stale `happy-trails-index-*` build files (but keeps the configured build
  log), and two live instances would share and replace the same
  `happy-trails-index.sqlite`.

On a 410k-track library the on-disk index measures ~373 MB, with a ~43–46 s
total worker build, ~560–600 MB peak build RSS, and ~75 MB steady process RSS;
the OS page cache holds the file and is reclaimable. `:memory:` mode peaks
around 920 MB RSS. Query latency is effectively the same once the file is in
page cache.

Every build appends JSONL diagnostics to `INDEX_BUILD_LOG_FILE` (by default
`happy-trails-index-build.log` beside the index). The log records whether an
existing index was reused or why it was rejected, the rebuild reasons
(database fingerprint and/or allowlist file changes), PostgreSQL and SQLite
phase timings, row counts, FTS rebuild times, progress/resource snapshots, and
errors. It contains no library contents or credentials. The startup sweep never
deletes the configured log, even when its name matches the index build-file
prefix, so the history survives restarts.

## Configuration

All variables are optional; see [`.env.example`](.env.example).

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | Full libpq URL. If unset, standard `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` apply. |
| `HOST` | `127.0.0.1` | Interface to bind. Use `0.0.0.0` to expose the app on the LAN. |
| `PORT` | `3000` | First HTTP port to try. If it is already in use, the server binds the next free port and logs the actual URL at startup. |
| `PUBLIC_BASE_URL` | — | Canonical origin used in social-card URLs (`og:url`, `og:image`, `<link rel="canonical">`). Must be an absolute `http(s)` origin with no path. When unset, each request's own origin is used, which is fine locally but should be set behind a proxy or tunnel. |
| `TRUST_PROXY` | off | Express `trust proxy` setting. Set it to the reverse proxy's address/CIDR, a preset such as `loopback`, or a hop count when the app sits behind a trusted proxy, so `req.ip` is the real client IP for login rate limiting (and `req.secure` is correct for cookie flags). Do not enable it on a directly exposed port. |
| `LOGIN_RATE_LIMIT_MAX` | `20` | Failed sign-ins allowed per client IP per window; further attempts get `429` with `Retry-After`. |
| `LOGIN_ACCOUNT_LIMIT_MAX` | `5` | Failed sign-ins allowed per account per window, regardless of client IP. |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | `900000` | Login rate-limit window (15 minutes). |
| `MUSIC_SCHEMA` | `public` | Schema containing the tables. Must be a plain identifier. |
| `MUSIC_TABLE` | `music` | Table to read. Must be a plain identifier. |
| `TRACK_TABLE` | `track` | Table used to map a music path to an AudioStation cover id. |
| `INDEX_DB_DIR` | `$TMPDIR/happy-trails-index` | Directory for the on-disk SQLite search index. The index is stored as `happy-trails-index.sqlite` and reused across restarts while its fingerprint and build signature are current. Must be writable and on a local filesystem; use a dedicated directory per running instance. Set to `:memory:` to keep the index in RAM (rebuilt every start). See [Index storage](#index-storage). |
| `INDEX_BUILD_LOG_FILE` | `INDEX_DB_DIR/happy-trails-index-build.log` | Append-only JSONL diagnostics for index builds: trigger/restore reason, query and SQLite phase timings, row counts, FTS rebuild times, memory/CPU/disk snapshots, and errors. Contains no library contents or credentials. |
| `DSM_URL` | — | Synology DSM base URL; required for user sign-in, in-app playback, and album covers. Falls back to `DSADDR`. |
| `AUDIO_STATION_LINK_ENABLED` | `false` | Enable Audio Station handoff links: modifier/middle-click on Play links, the album dialog's secondary Audio Station link, the error fallback link, and the `/play` routes. Requires a resolved `DSM_FRONTEND_URL` (or `DSM_URL`). The legacy `AUDIO_STATION_FALLBACK_ENABLED` name is accepted when this variable is unset. |
| `SCREEN_WAKE_LOCK_ENABLED` | `true` | Keep the screen awake while the native player is playing. Uses the browser Screen Wake Lock API; best-effort and only while the page is visible. Set to `false` to disable. |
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
| `REGION_TAGS` | — | Additional genre tags to classify as countries/regions, separated by a vertical-bar character. ISO country names, macro-regions, and common subnational regions are detected automatically. |
| `SERIES_DENYLIST` | — | Series names that remove an album from all series when found anywhere in its title. Separate entries with a vertical-bar character; matching ignores case, accents, and apostrophes. |
| `SERIES_ALLOWLIST_FILE` | — | Path to a UTF-8 text file of additional series for album titles without `{...}`, one entry per line in the file. Each entry is `Series Name=title substring`; an entry without `=` uses the same text for both. Entries are checked in configured order and only the first match per album is retained; several entries may share a name to aggregate albums. Matching ignores case, accents, and apostrophes. The split is on the last `=`, so a series name may contain `=`. Relative paths resolve from the project root. A missing file is logged as a warning (`allowlistWarnings` in `/api/status`) and treated as empty. |
| `TRACKS_FOLDERS` | — | Folders holding loose tracks, such as covers collections and random-track folders. Entries are `Series Name=folder prefix`, separated by a vertical-bar character; an entry without `=` uses the folder's basename as the series name. Tracks under them stay fully indexed and searchable in Tracks mode and carry that track-only series; the albums they name are hidden from the Albums view, album-mode Play all, and album facet counts. Prefixes cover the whole subtree; trailing slashes are ignored; the first matching folder wins. |
| `IGNORE_FOLDERS` | — | Plain folder prefixes excluded from the index entirely: their files appear nowhere (Albums, Tracks, search, facets, album dialogs, playback), and the change fingerprint ignores them, so edits there do not trigger rebuilds. Subtree prefixes separated by a vertical-bar character; an ignore entry wins when a path matches a `TRACKS_FOLDERS` entry. |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | Per-query statement timeout. |

### Behind DSM's reverse proxy

When DSM (nginx) terminates TLS and forwards to the app, Express sees the
proxy as the socket peer. Set `TRUST_PROXY` so login rate limiting sees the
real client IP and `mw_session` gets the `Secure` flag. Per-account rate
limiting works either way.

1. **Keep the app port off the LAN.** Bind the published container port to
   loopback so clients must go through the proxy and cannot forge forwarding
   headers themselves:

   ```bash
   docker run --rm -p 127.0.0.1:3000:3000 ...
   ```

   In Container Manager, bind the published port to `localhost`.

2. **Trust exactly one hop:**

   ```dotenv
   TRUST_PROXY=1
   ```

   DSM's reverse proxy normally sends `X-Forwarded-For` (appending the real
   client) and `X-Forwarded-Proto`. You can confirm by temporarily logging
   `req.socket.remoteAddress` and `req.headers['x-forwarded-for']` for one
   request; `req.ip` should be the browser's address, not the Docker gateway.

3. **If the port must be exposed**, use the proxy's address or subnet instead
   of a hop count, so only proxy connections can influence `req.ip`:

   ```bash
   docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}'
   # TRUST_PROXY=172.17.0.1  (or the bridge subnet, e.g. 172.17.0.0/16)
   ```

4. **`TRUST_PROXY=loopback`** is only right when the proxy connects from
   `127.0.0.1` (Docker host networking or the app running directly on DSM).
   With ordinary bridge networking the app sees the bridge gateway, so
   `loopback` silently disables per-IP limiting and cookie `Secure`.

Never use `TRUST_PROXY=true`: with an appending proxy, Express would trust a
client-supplied `X-Forwarded-For` entry. Leave `TRUST_PROXY` unset when the app
is accessed directly.

### On a LAN with Caddy

The repository includes a [`Caddyfile`](Caddyfile) that serves the app on port
8080 to other devices on the local network. Keep the app on its default
loopback bind:

```dotenv
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=loopback
```

`TRUST_PROXY=loopback` makes Express trust Caddy's forwarding headers when Caddy
runs on the same host. If Caddy runs in a container, use the bridge address or
subnet instead, as described above.

Start the app, then from the repository root:

```bash
caddy run --config Caddyfile
```

Browse to `http://<laptop-lan-ip>:8080`. The Caddyfile forwards Range requests
and disables response buffering for the Audio Station stream. It also disables
Caddy's admin endpoint so the standalone proxy can run alongside a Caddy system
service; remove the `admin off` block if this is your only Caddy instance. The
default block is plain HTTP; sign-in sends DSM credentials, so use it only on a
trusted LAN or uncomment the `tls internal` HTTPS example and trust Caddy's
local CA on the client devices.

If the page works from the laptop but not from other LAN devices, allow the
port through the host firewall. On Ubuntu/Pop!_OS with UFW:

```bash
sudo ufw allow from 192.168.0.0/24 to any port 8080 proto tcp
sudo ufw status verbose
```

Adjust the subnet to match the LAN. If the devices are on a guest Wi-Fi or an
AP with client isolation, they will still be unable to reach the laptop.

If you use the Audio Station fallback with `DSM_FRONTEND_URL=:port`, add the
Caddy origin (for example `http://192.168.1.20:8080`) to
`DSM_FRONTEND_ALLOWED_ORIGINS`.

## Theory of operation

The `mediaserver` database holds >400k tracks across >30k raw album titles (before merging
multi-CD variants). Parsing the comma-separated `genre` column and grouping by
album in SQL on every request is slow (multi-second queries on the production
dataset), so the server aggregates the library into a persistent SQLite index
and rebuilds it silently when its periodic change check detects new data (see
below). The index is reused across restarts while its stored fingerprint and
build signature are current:

The aggregated rows are parsed and written to a SQLite database (on disk by
default; see [Index storage](#index-storage)).
The genre string is split on commas, trimmed, deduplicated, and stored in
`genres`/`album_genres` or `regions`/`album_regions`, depending on whether the
tag is a country/region name. Album titles are normalised by stripping a
whitespace-separated ` // ...` suffix; rows that end up with the same title and
artist are merged: track counts and durations are summed, the newest upload
date wins, and tags are unioned. Parsed artists and the original raw titles are
kept in `album_artists` (with a folded `artist_key` used by the exact
`albumartist:` search and the Artists view) and `album_sources`. Distinct non-empty `comment`
values are trimmed, deduplicated across the album's tracks and merged source
titles, and stored per album in `album_comments`; the album dialog renders them
in sorted order in its header and linkifies absolute `http(s)` URLs. The
original raw titles, all track-level artists, and composer tags are folded into
the FTS search text, so labels such as "The Vanilla Tapes", guest artists, and
composers still match.

Every `music` row is also written to a `tracks` table with its title, track
artist, album artist, raw source title, composer, and its own genre/region
display names and keys, plus a separate `track_search` FTS index. Track search
uses the track's own tags for `genre:` and `region:` filters; album-title and
`serie:` terms resolve through the album. `track:` searches track titles and,
in Albums mode, finds albums that contain a matching track. In file-backed mode
the aggregation and SQLite build run in a worker thread; the main thread keeps
serving the previous index and the server listens from startup.
See
[`docs/sqlite-index.md`](docs/sqlite-index.md) for the schema and query
equivalents.

Folder prefixes in `IGNORE_FOLDERS` remove their rows in PostgreSQL before any
aggregation or fingerprinting: such files never reach the SQLite index, album
dialogs, or playback, and edits under them do not cause a rebuild. Ignored rows
are removed before loose-track detection, so `IGNORE_FOLDERS` takes precedence
when a path matches both settings.

`TRACKS_FOLDERS` entries have the form `Series Name=folder prefix` (an entry
without `=` uses the folder's basename). They change album visibility, not
indexing. An album is flagged `track_only` when every one of its raw titles
consists solely of tracks under those prefixes. Such albums keep their track
counts, tags, sources, and comments in the index, and their tracks remain in
the Tracks view, but the albums are omitted from the Albums listing, album-mode
Play all, the status album total, and the album side of facet counts. A mixed
album with at least one track outside a loose folder stays visible with its
normal counts.

Each track under a `TRACKS_FOLDERS` prefix also gets that folder's series name
as a track-level series. It appears on Track rows, in the Series facet with
`albumCount = 0`, and matches `serie:` and bare search in Tracks mode; it is
never attached to an album. If an album series and a folder series share a
name, they aggregate into one facet row.

Facet rows carry both counts, precomputed at build time: `albumCount` counts
visible albums; `trackCount` counts every indexed track, using the track's own
genre/region tags, its album's series, and its folder series, so it matches the
Tracks-mode filter result. The client displays the count for the active mode
and hides rows whose active-mode count is zero.

Country/region detection uses `Intl.DisplayNames` for ISO 3166 country names in
English, French, German, Spanish, Portuguese, and Italian, plus UN M49
macro-regions and a curated list of subnational regions, historical countries,
and spelling variants (`Corsica`, `Catalonia`, `Andalusia`, `Byelorussia`,
`Zaire`, …). Matching is exact after folding case, accents, and apostrophe
variants; `REGION_TAGS` adds site-specific names. Compound tags such as
`Jazz/Brazil` are still treated as genres because only whole tags are
classified.

Search folding lowercases the text, applies Unicode NFKD, removes combining
marks, and maps Latin letters that NFKD leaves intact (`ø`→`o`, `æ`→`ae`,
`œ`→`oe`, `ß`→`ss`, `ł`→`l`, `đ`→`d`, `ð`→`d`, `þ`→`th`, `ı`→`i`, and a few
others). Arabic presentation-form ligatures are decomposed to their component
letters (the lam-alef forms U+FEF5–U+FEFC become `لا`, and the Bismillah
ligature U+FDFD becomes `بسم الله الرحمن الرحيم`), and tatweel/kashida
(`ـ`, U+0640) is removed, so `مـحـمـد` matches `محمد`. It then removes every
non-alphanumeric character except whitespace,
so `-M-` and `M` behave identically and `Therapy?` matches `Therapy`; spaces
still separate words. A value made only of punctuation keeps its punctuation
in the fallback so unrelated names do not collapse. The folded text is stored
in `albums.search_text`, and queries are folded with the same function, so
accented, unaccented, and punctuation-decorated searches match in either
direction. Artist and album sort ranks use this same folding. `album_search` is
an FTS5 table using the `trigram` tokenizer, which preserves substring
semantics; phrases shorter than three characters fall back to an exact
`instr()` scan.

The search expression parser supports plain keyword phrases, `album:`,
`artist:`, `albumartist:`, `track:`, `serie:`, `composer:`, `source:`,
`genre:`, and `region:` fields, quoted phrases, implicit/explicit `AND`, `OR`,
and parentheses. `albumartist:` is an exact lookup on the parsed album-artist
key; `genre:`, `region:`, and `serie:` likewise use mapping-table lookups. Field
terms target dedicated folded columns; each FTS term is evaluated once in a
materialized CTE so `OR` expressions do not rescan the FTS index per album.
Composer values come from the track-level `composer` column populated from
FLAC/ID3 tags.

Series/label values are extracted from `{...}` groups in the album title. Each
group is split on `/` (spaces are optional), and every resulting token is a
distinct series; no other tokenizing is applied, so `{A, B}`, `{A feat. B}`,
and `{Earth, Wind & Fire}` stay one name each. Every group in a title
contributes its tokens.

`SERIES_ALLOWLIST_FILE` adds series for album titles that have no `{...}` tokens.
Each entry has the form `Series Name=title substring` (an entry without `=`
uses the same text for both). The substring is matched anywhere in the title,
ignoring case, accents, and apostrophes; entries are checked in configured
order and only the first match is retained for the album. Several entries may
map different substrings to the same series name, in which case their albums
aggregate into one Series facet row. Albums with braced series are not
considered for the allowlist.

`SERIES_DENYLIST` replaces `SERIES_EXCEPTIONS` and is applied last. If any
denylist entry occurs anywhere in the album title, the album is removed from
**all** series, whether the series came from braces or the allowlist. There are
no default entries.

Values are stored in `album_series`, matched exactly with `serie:` (alias
`label:`), and are also part of the all-field text. In Tracks mode, `serie:`
also matches a track's `TRACKS_FOLDERS` series.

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

Genres and regions are matched case-insensitively; region keys also fold
accents and apostrophe variants. Facet counts are the number of merged albums
carrying each tag. The UI writes selections as `genre:` / `region:` query
terms: **any** joins the terms with `OR`, **all** with `AND`, and the genre and
region groups are combined with `AND`. Sorting uses precomputed dense ranks
that reproduce the old `Intl.Collator` ordering, including its
case/accent-insensitive ties; artist and album name ranks also ignore
punctuation. Random sorting orders by a deterministic hash of the row id and
seed, so successive pages and Play all refills stay in one shuffle; it cannot
use an index and sorts the whole result set. Filtering, searching, and
pagination are single SQLite queries; the current dataset answers typical
searches in a few milliseconds.

### Change detection and refresh

Instead of rebuilding on a fixed interval, the server runs a cheap aggregate
every `LIBRARY_CHECK_MS` (default 60s): row count, `MAX(date)`, `MAX(mdate)`,
`SUM(filesize)`, and `MAX(id)` over `fs_online` rows. The fingerprint is stored
in the SQLite index at build time and read back when a persisted index is
reused. If it differs from the live fingerprint, the server rebuilds in the
background, swaps the snapshot atomically, and increments `libraryVersion`.
The first check runs immediately at startup, so a database that changed while
the server was down is picked up without waiting for the first interval. The
same check hashes `ARTIST_ALLOWLIST_FILE` and `SERIES_ALLOWLIST_FILE`: a
meaningful edit reloads the allowlists, rebuilds the artist masking patterns,
recomputes the build signature, and triggers the same atomic rebuild.
Whitespace-only edits update the stored hash without rebuilding; unreadable
files are logged and retried on the next interval. The rebuild reasons
(`database fingerprint changed`, `artist allowlist changed (path)`,
`series allowlist changed (path)`, `no index available`, `no persisted index`,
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
The same poll carries the session's `authenticated`/`account` state; if the
session disappears, the client clears user-specific UI while leaving an active
stream alone. The poll also compares the server's version with the version of
the data it rendered.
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
added if that matters. The check is a cheap scan (sub-second); the rebuild is
the expensive part (~43–46s on the reference library, in a worker thread).

Track lists are **not** cached: opening an album issues a parameterized,
index-backed query against `music` for every raw title merged into it, and
returns the current rows. The response carries each track's original title,
composer tag, and source title, so the dialog can group merged CDs under their
labels (`Main album`, `The Vanilla Tapes`, `CD02 …`) instead of relying on disc
numbers that often repeat across the sources. Composer tags are surfaced under
the track artist only when they add information (they are suppressed when
equal to the track or album artist), and each parsed composer name links to a
top-level search. The client caches responses for the lifetime of the page.

### Album metadata

Covers are fetched through the server; the optional cover service account is
never exposed to the browser. Each merged album keeps a representative file path (preferring the
main, unsuffixed source). When a cover is requested, the server resolves that
path to `track.id` — `music.id` uses a different sequence — and calls the
AudioStation cover API with `id=music_<track.id>` and `output_default=false`,
so albums without artwork produce a 404 instead of Synology's generic image.
The UI then keeps the generated gradient cover. Cover bytes are cached in a
bounded LRU (`COVER_CACHE_ENTRIES`) and served with a one-day browser cache;
the client requests them lazily as cards become visible.

Album booklet PDFs use Synology FileStation. The representative media path is
`/volume1/music/...`; FileStation addresses the same file as `/music/...`, so
the server strips the volume prefix and lists that folder with
`SYNO.FileStation.List` (`list`). Every regular file whose name ends in `.pdf`
(case-insensitive) becomes a pill in the album dialog, labelled with its
filename minus the final extension and sorted naturally. Each pill opens
`GET /api/albums/:key/artworks/:filename`, which streams the file through
`SYNO.FileStation.Download` (`mode=open`) and forwards browser range requests,
so the browser's own PDF viewer can open and seek in even very large booklets
without buffering them in server memory. Filenames are validated as single
path segments and the `Content-Disposition` header is sanitized. The folder
listing is cached briefly in memory; empty listings are retried sooner than
non-empty ones. The service account needs read access to the music share.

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

### Recent searches

The search dialog keeps the last `SEARCH_HISTORY_LIMIT` explicit searches
(default 50) in the browser's localStorage under
`happy-trails.search-history`, newest first. Queries submitted from the dialog,
artist/composer links, help examples, and filter chips are recorded; facet
selections, URL restores, and Back/Forward are not. Duplicates are removed
case-insensitively, keeping the most recent casing, and each query is capped at
200 characters. In the dialog, `↑` recalls older entries and `↓` moves newer;
`↓` past the newest restores the draft that was in the input. The list is
stored only in that browser. Set `SEARCH_HISTORY_LIMIT=0` to disable it.

### Navigation history

Every committed search, facet change, match-mode change, sort change, view-mode
change, and clear action pushes a browser history entry whose URL carries the
filter and layout state. A search is applied only when it is submitted from the
search dialog, so each submission is one entry; typing a draft changes neither
the URL nor the results. Escape, the backdrop, and the close button discard the
draft and leave the header showing the last applied query. Back returns to the
previous applied query rather than stepping through every keystroke. Loading
more albums, scroll position, map pan/zoom, and full-screen changes are not part
of the recorded state.

Opening an album pushes another entry at `/album/<key>` with the current
search/filter query, so Back closes the dialog and returns to the previous
state, while Forward reopens it. The full album summary is also stored in
`history.state`, which lets a reload or Back/Forward restore the dialog without
refetching it. Closing the dialog with its close button, Escape, or the
backdrop calls `history.back()`, which consumes the modal entry instead of
leaving a stale one. When the album path was opened directly (a shared link
with no app entry behind it), closing replaces the entry with the underlying
search list instead of leaving the app. Searches and filter changes started
from inside the dialog close it for navigation but keep the dialog entry behind
the new state, so Back reopens the album.

Playlist details live at `/playlist/<key>`, where `<key>` is the URL-safe
base64url form of the playlist id. Legacy
`?view=playlists&playlist=<id>` links are rewritten to that path on load.

### Social cards

The server injects per-URL metadata into the SPA shell before sending it, so
link unfurlers see the right title and image without running JavaScript:

- `/album/<key>`: `Album — Artist`, a description from year, track count, and
  genres, `og:type=music.album`, and the album cover as `og:image` (falling back
  to the bundled `share-default.png` when the album has no cover).
- `/?q=…`: a search title, `og:type=website`, and a canonical URL built from the
  known search parameters (transient parameters such as `login` and tracking
  values are dropped).
- `/playlist/<key>`: for shared playlists, the resolved playlist name. Personal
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

### Sign-in and playback

Native playback streams a track through `GET /api/stream/:id`, which proxies
Synology's `AudioStation/stream.cgi` with the signed-in user's session. The
browser never receives the DSM token or cookies. Range requests are forwarded,
so the footer player can seek. The footer player, preload/advance logic, queue
editing, and persistence are described in
[docs/native-playback.md](docs/native-playback.md).

Play controls on album cards, the album dialog, and track rows start native
playback. They are always shown; while signed out, clicking one opens the
sign-in dialog and starts the pending playback after a successful login. The
footer appears once signed in and playing. The stream endpoint independently
returns `401` without a session. Album and playlist Play start their paged
queues from the first track. A track Play starts the same queue from the
clicked track (fetching its page when it is beyond the first page) and always
starts playing.
When `AUDIO_STATION_LINK_ENABLED=true` and a frontend target is configured,
Ctrl/Cmd-click (or a middle-click) on a Play link opens the Audio Station
handoff instead. The album dialog also shows a secondary **Audio Station** link
and an unplayable track's error state links to it. Audio Station links are
disabled by default (`AUDIO_STATION_LINK_ENABLED=false`), and the `/play`
routes return `503` while disabled.

Users sign in with their own DSM account from the app's header. The browser
posts the username and password to `POST /api/session/login`; the server
verifies them with `SYNO.API.Auth` and keeps a `DsmClient` for that user in an
in-memory session (8-hour idle TTL), referenced by an HttpOnly `mw_session`
cookie. Authenticated activity — playback stream requests, library queries,
personal playlist/pin calls, and playback handoffs — renews both the server
expiry and the cookie. Background `/api/status` polling deliberately does not
renew it, so an unattended tab still expires. Passwords are never written to
disk or returned to the browser; the in-memory client retains them only so it
can renew an expired DSM token. Signing out (or restarting the server) drops
the session. If the session disappears while the app is open, the client
clears the signed-in UI; an already-playing stream is allowed to finish, and
the next session-requiring action or stream rejection reopens sign-in. Accounts
with two-factor authentication are not supported.

Play links point at `GET /play/:key` in a new tab. The card Play chips and the
dialog Play button are always rendered. Without a signed-in app session, the
route queues nothing and redirects to `/?login=1&play=…`; the app opens the
sign-in dialog and continues to playback after a successful sign-in. The dialog Play button
follows the **Matching tracks / Show all** toggle: matching mode passes the
current search as `q` and queues only matching tracks, while Show all queues the
whole album. With a session, the route resolves the album's source titles to
AudioStation song ids by joining `music` to `track` on `path`, ordered by source
title, disc, and track.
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

Notes on the data:

- "Latest upload date" uses `date`. `mdate` is the media server's modification
  time, which changes when files or metadata are touched and would make edited
  albums look newly added, so it is not used for the "Added on" sort.
  Both columns are wall-clock `timestamp` values without a zone; they are
  displayed as recorded rather than converted between time zones.
- Tracks with `fs_online = false` are excluded.
- Albums with no `album_artist` fall back to the track artist; albums without an
  artist fall back to `Unknown Artist`; a missing/empty album title becomes
  `(Unknown Album)`.
- The multi-CD suffix must be preceded by whitespace. Titles that use `//`
  inline without spaces (there is one such title in the current library) are
  left untouched.
- Some genre values are inconsistent in the source data (for example
  `Bossa Nova`, `Bossa Nova. Jazz`, and `Bossa Nova+Jazz` are three genres).
  The facets mirror the data rather than trying to normalise those labels.
  Country/region detection also works on whole tags only, so `Jazz/Brazil`
  remains a genre even though `Brazil` alone is a region. Detection classifies
  tags individually rather than canonicalising them, so multilingual variants
  such as `Germany`/`Allemagne` can appear as separate region entries.

If the database is unavailable at startup, the HTTP server still starts and
returns an explanatory error; the UI retries automatically and the change
check keeps retrying in the background.

## Tests

The suite is deterministic and does not require PostgreSQL, DSM, or network access. It uses synthetic album/track fixtures and fake cover, session, and playback services. `tests/helpers/test-env.ts` is loaded with `node --import` before the app config, clearing the search-related overrides (`SERIES_ALLOWLIST_FILE`, `SERIES_EXCEPTIONS`, `ARTIST_SEPARATOR_WORDS`, `ARTIST_ALLOWLIST_FILE`, `REGION_TAGS`, `TRACKS_FOLDERS`, `IGNORE_FOLDERS`) so a developer `.env` cannot change fixture results.

```bash
npm run test:install-browsers  # once per machine/CI
npm run lint                   # ESLint
npm run typecheck              # server, client, and tests
npm test                       # API + search + artwork + client + all UI browsers
npm run test:chromium          # backend + Chromium UI
npm run test:firefox           # backend + Firefox UI
npm run test:webkit            # backend + WebKit UI
npm run test:api               # Express endpoints
npm run test:artwork           # media-path to FileStation path mapping
npm run test:client            # pure client queue-source/window unit tests
npm run test:config            # DSM frontend URL parsing
npm run test:search            # parser + SQLite search/tag combinations
npm run test:security          # proof-of-vulnerability audit suite
npm run test:ui                # Playwright UI tests (Chromium + Firefox + WebKit)
npm run test:ui:chromium       # Playwright, Chromium only
npm run test:ui:firefox        # Playwright, Firefox only
npm run test:ui:webkit         # Playwright, WebKit only
npm run test:ui:headed         # Playwright with visible browsers
```

On Linux, `npx playwright install --with-deps chromium firefox webkit` installs
the required system libraries (it needs `sudo`). If every WebKit test fails
immediately with `Host system is missing dependencies` or `libavif13`, the
WebKit browser cannot launch, so even non-audio tests fail before the page
opens. Install the system dependencies once:

```bash
sudo npx playwright install-deps webkit
# On Ubuntu 22.04 / Pop!_OS 22.04, the fallback build may instead need:
sudo apt install libavif13
```

CI installs WebKit with `--with-deps`. Playwright's WebKit is desktop WebKit,
not Apple Safari; real Safari/iOS behavior still needs a device or cloud-browser
check.

- API tests start the real Express app via `createApp()` with an injected fixture index.
- Stream tests cover native playback auth, `Range`/`HEAD` forwarding, MIME normalization, missing tracks, unsupported ranges, and DSM failure mapping.
- Search tests cover bare and fielded terms, quoted phrases, `AND`/`OR`/`NOT`, parentheses, aliases, accent folding, composer search, genre/region modes, combinations, the album and track indexes, `track:`-in-Albums matching, and file-backed index creation/cleanup plus the worker handoff (`persist`/`open`).
- Artwork tests cover the `/volumeN/share` to `/share` path conversion used by FileStation.
- UI tests use a fixture server with expanded sample data, so facet counts, artist punctuation, composer links, Play controls and sign-in continuation, album PDF pill visibility, recent-search recall and limits, the Albums/Tracks/Playlists/Pins switch, compact track rows, playlist lists/details/paging/Play, pinned playlist sections, Pins grid/album/artist/genre actions, and smart-query click-through, Back/Forward search/mode/dialog restoration, help popups, the full-screen Cover Flow slideshow (auto-advance, lazy page loading, looping, dialog pause/resume, and exit-stops), and the sticky error banner are checked against stable data. The player tests cover album and track-started album queues, transport controls, seeking, queue reorder/removal, volume/mute, keyboard shortcuts, unsupported-format warnings, reload persistence, playback continuing while album dialogs open, and Play all in both modes including page-size-based refills after the visible query changes.
- Pure client tests cover the Play all window/cursor arithmetic in `src/client/queueSource.ts` and recent-search sanitizing, deduplication, and limits in `src/client/searchHistory.ts`; backend tests cover the album-mode flattening order and pagination. The artist-allowlist audit tests cover candidate generation, Discogs primary/variation matching, classification precedence, merged output, and denylist files.
- Assertions use set relationships (unions/intersections), field membership, ordering, pagination slices, and UI-versus-API totals instead of fixed catalogue result counts.
- Playwright is configured in `playwright.config.ts` with Chromium, Firefox, and WebKit projects; it starts `tests/fixtures/ui-server.ts` on port 4173 and builds the client before running. The player tests use a silent synthetic WAV, so local runs do not produce sound.
- `.github/workflows/ci.yml` runs lint, typecheck, backend tests, and Playwright tests on every push and pull request.

## API

Most endpoints return JSON; cover and artwork endpoints return images or PDFs,
and the `/play` endpoints redirect to DSM or render a small HTML error page.

### `GET /api/about`

Package metadata for Help → **About Happy Trails**, read from the repository's
`package.json` and normalized for the browser: `name`, `version`,
`schemaVersion` (the SQLite search-index schema), `description`, `author` and
`contributors` (each with a name and an optional http(s) URL), `issuesUrl` from
`bugs.url`, and `homepageUrl`. Only `http:`/`https:` links are accepted.

```json
{
  "name": "happy-trails",
  "version": "4.4.0",
  "schemaVersion": 21,
  "description": "Browse the Synology mediaserver music library.",
  "author": { "name": "Karim Ratib", "url": "https://karimratib.me/" },
  "contributors": [
    { "name": "deepseek-v4-flash", "url": "https://platform.deepseek.com/" }
  ],
  "issuesUrl": "https://github.com/infojunkie/happy-trails/issues",
  "homepageUrl": "https://github.com/infojunkie/happy-trails#happy-trails"
}
```

### `GET /api/status`

Index state and library totals. `libraryVersion` identifies the current
snapshot; clients compare it with the version of the data they loaded to decide
whether the Refresh control is enabled. `albumCount` counts albums visible in
the Albums view (loose-track collections are excluded); `trackCount` counts
every indexed track. `pageSize` is the effective `PAGE_SIZE` (clamped by
`MAX_PAGE_SIZE`), which the client uses for paging and the Play all queue
window. `coverflowIntervalMs` is the full-screen Cover Flow album duration.
`lastCheckedAt` and `refreshing` describe the change-detection loop;
`lastChangeReasons` lists why the most recent rebuild was triggered, and
`allowlistWarnings` lists missing allowlist files.
`playbackEnabled` is true when a DSM URL is
configured, i.e. when users can sign in and use the native Play controls.
`audioStationLinkEnabled` reports whether the optional Audio Station handoff
links/routes are enabled (`AUDIO_STATION_LINK_ENABLED`, off by default).
`screenWakeLockEnabled` controls whether the native player may hold a screen
wake lock while it is playing. `authenticated` and `account` report whether
this request carries a valid session; the frontend uses them as its session
watchdog. Status polling does not renew the session.

```json
{
  "ready": true,
  "albumCount": 33356,
  "trackCount": 410089,
  "libraryVersion": 1,
  "lastRefreshed": "2026-11-02T12:00:00.000Z",
  "lastCheckedAt": "2026-11-02T12:00:30.000Z",
  "lastChangeReasons": ["database fingerprint changed"],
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

### `GET /api/genres`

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

### `GET /api/albums`

| Parameter | Description |
| --- | --- |
| `q` | Search expression, up to 200 characters. Supports plain keyword phrases and `album:`, `artist:`, `albumartist:`, `track:`, `genre:`, `region:`, `serie:`, `composer:`, and `source:` fields with quoted phrases, `AND`/`OR`, and `NOT(...)`; see [Search syntax](#search-syntax). Genre and region facets are expressed here too. |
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

### `GET /api/albums/:key`

Returns one album summary by the opaque `key` from the album listing, in the
same shape as an `albums[]` entry. The track list uses it to open the album
dialog without loading the album listing. Returns `404` for an unknown key.

#### Search syntax

The `q` parameter accepts `field:value` terms. A plain list of keywords searches
all fields as one contiguous phrase, and a single bare term likewise searches
every field. Field values containing spaces or parentheses must be quoted; a
quoted value is matched as a contiguous phrase rather than as separate words.
If an unquoted keyword phrase returns zero results in the active mode (Albums,
Tracks, Artists, Pins, or the album dialog track filter), the same words are
retried as independent all-field terms combined with `AND`; the response then
includes `fallback: "all-words"` and the UI shows a notice. Explicitly quoted
phrases (`"fernanda jobim"`) never fall back. In the album dialog, if no track
matches the entire query, tracks matching at least one positive query term are
marked as matching so the contributing tracks are shown instead of an empty
list; terms under `NOT(...)` are not counted as contributors.

Prefix a term value with `=` to require complete folded words rather than a
substring: `=road`, `="abbey road"`, `artist:=beatles`,
`album:="abbey road"`, `track:=guitar`. A quoted phrase must match complete
adjacent words, and the operator works with fields, parentheses, and
`AND`/`OR`/`NOT(...)`. The operator has no effect on fields that are already
exact (`albumartist:`, `genre:`, `region:`, `serie:`).

| Field | Matches |
| --- | --- |
| `album` | Merged album title and all raw source titles. |
| `artist` | Effective album artist, parsed artists, and track-level artists in Albums mode; the track artist or album artist in Tracks mode. |
| `albumartist` | Parsed album artist only, matched exactly as a folded full name (`albumartists`, `album_artist`, and `album-artist` are aliases). Unlike `artist:`, track-level guest credits do not match. |
| `track` | Track titles. In Albums mode, returns albums that contain a matching track. |
| `genre` | Genre tags, excluding country/region tags, matched exactly (`genres` is an alias). |
| `region` | Country/region tags from the genre column, matched exactly (`regions` is an alias). |
| `serie` | Series/label names from `{...}` groups split on `/`, the first matching `SERIES_ALLOWLIST_FILE` entry for a title without braces, and (in Tracks mode) a track's `TRACKS_FOLDERS` series. Matched exactly. Albums whose title contains a `SERIES_DENYLIST` entry are omitted entirely. `label` is an alias. |
| `composer` | Composer tag values from the FLAC/ID3 metadata (`composers` is an alias). |
| `source` | Raw source titles only, such as multi-CD labels (`disc` is an alias). In Tracks mode, this track's raw source title. |
| `all` / `any` | All indexed fields, equivalent to a bare term. |

In Tracks mode, terms are evaluated per track. `genre:` and `region:` match
each track's own tags, while `serie:` matches the album's series or the
track's folder series. `albumartist:` matches the album's parsed album artist
(so all tracks of that album match). Because `albumartist:X` is a subset of
`artist:X`, `artist:X albumartist:X` resolves to the album-artist result;
`artist:X NOT(albumartist:X)` finds guest/track-only appearances. The sidebar follows
the mode: album counts in Albums mode, track counts in Tracks mode (labelled
“Count of matching tracks”); both are computed so each count equals what
selecting that filter returns.

A query made only of unquoted keywords is tried as one contiguous phrase first:
`abbey road` behaves like `"abbey road"` until that produces no results, at
which point it is retried as `abbey AND road`. Use `abbey AND road` directly to
skip the phrase pass, or quote `"abbey road"` to stay phrase-only. For
expressions containing fields, operators, or quotes,
adjacent terms are implicitly ANDed. Operators are case-insensitive; `AND`
binds more tightly than `OR`; parentheses group expressions. `NOT(...)`
excludes everything matching the parenthesized expression; the parentheses are
required so a literal word `NOT` stays searchable. `NOT` can be nested and
combined like any other primary. Matching is case-, accent-, ligature-, and
punctuation-insensitive, including quoted phrases. Spaces remain word
separators.

```text
album:"abbey road"
album:="abbey road"
artist:=beatles
artist:beatles OR artist:stones
albumartist:"Miles Davis"
genre:"Jazz" region:"Brazil"
composer:"Antonio Carlos Jobim"
serie:"Rock Candy"
(album:road OR album:street) artist:beatles
source:"Vanilla Tapes"
track:"Freddie Freeloader"
NOT(album:"abbey road")
artist:beatles NOT(genre:"Jazz")
```

Unknown field names are treated as ordinary text, so titles containing colons
still work. An incomplete or malformed expression, including a `NOT` without
its closing parenthesis, falls back to the previous all-field token search.

### `GET /api/artists`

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

### `GET /api/tracks`

Track-level counterpart to `/api/albums`, used by the Tracks result list.

| Parameter | Description |
| --- | --- |
| `q` | The same search syntax. Bare terms match the track title, artists, source title, composer, album title, the track's own genre/region tags, and album series names. `artist:` matches the track or album artist; `genre:` and `region:` are exact per-track tag filters; `serie:` is an exact album-level filter. |
| `sort` | `added` (default; per-track upload date), `released`, `artist`, `album`, or `random`. |
| `order` | `desc` (default) or `asc`. Ignored by `random`. |
| `seed` | Unsigned 32-bit shuffle seed for `sort=random` (default `0`). |
| `offset` | Default `0`. |
| `limit` | Default `PAGE_SIZE` (48), maximum `MAX_PAGE_SIZE` (200). |

Each row includes the `music.id` (the id `/play/track/:id` accepts), the visible
`artist` and parsed `artists`, the album artist, the opaque `albumKey` and
merged `album` title, the raw `sourceAlbum`, disc/track/duration, and this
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
      "sourceAlbum": "Danama",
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

### `GET /api/playback/tracks`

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

### `GET /api/playlists`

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

### `GET /api/playlists/:id/tracks`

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

### `GET /api/pins`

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

### `GET /api/albums/:key/tracks`

Returns the tracks of every raw album title merged into the album, ordered by
disc, track number, and title. `sourceAlbums` lists the raw titles in display
order, each track's `sourceAlbum` identifies the title it came from,
`composer` is the nullable track-level composer tag, `composers` contains the
individual names parsed from it, and `matches` says whether the track matches
the optional `q` search expression. `genre` is the raw track genre tag;
`genres` and `regions` split and deduplicate it into display names, using the
same genre/region classification as the album listing. `key` is the value from
the album listing.

`q` uses the same syntax as `/api/albums`; filtering is evaluated per track, so
`composer:beatles` flags only tracks with a matching composer and
`track:"come together"` flags only matching track titles.

```json
{
  "album": "Danama",
  "artist": "Arat Kilo",
  "sourceAlbums": ["Danama"],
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
      "sourceAlbum": "Danama",
      "genre": "Jazz, Funk, Ethiopia, France",
      "genres": ["Jazz", "Funk"],
      "regions": ["Ethiopia", "France"],
      "year": 2025,
      "track": 1,
      "disc": 0,
      "duration": 235,
      "bitrate": 873000,
      "frequency": 44100
    }
  ]
}
```

### `GET /api/albums/:key/cover`

Returns the album artwork as `image/jpeg` or `image/png` with
`Cache-Control: private, max-age=86400` and an ETag. Returns `404` when the
album has no artwork, covers are not configured, or the path cannot be resolved
to an AudioStation song; `400` for an invalid album key. The client falls back
to its generated cover on any failure.

### `GET /api/albums/:key/cover/original`

Streams the full-resolution cover image from the album folder through
FileStation. Synology's AudioStation cover API only exposes a 480px JPEG, even
for `view=original`; the original is normally `Folder.jpg` (or a similarly
named image) beside the tracks. The server checks common names such as
`Folder.jpg`, `cover.jpg`, `front.jpg`, and their PNG/JPEG variants, then
streams the first match with `Range` support. Returns `404` when the album
folder has no recognized cover file, covers are not configured, or the album
has no representative path; `400` for an invalid key. The lightbox falls back
to `/api/albums/:key/cover` when this endpoint returns an error. The configured
DSM service account needs FileStation read access to the music share.

### `GET /api/albums/:key/artworks`

Returns `{ "pdfs": [{ "name": "Artwork.pdf", "label": "Artwork" }, ...] }` for
every PDF in the album folder, sorted naturally by filename. `label` is the
filename with its final extension removed. Returns `200` with an empty array
when the album has no representative path, the folder has no PDFs, or DSM is
not configured, and `400` for an invalid album key. The response uses a
five-minute private browser cache.

### `GET /api/albums/:key/artworks/:filename`

Streams the named PDF with `Content-Type: application/pdf` and
`Content-Disposition: inline` (ASCII fallback plus an RFC 5987 filename), so the
browser opens it in its default PDF viewer. `filename` must be a single path
segment ending in `.pdf`; traversal-shaped names return `400`. `Range` requests
are forwarded to FileStation; a `206` response includes `Content-Range`.
Returns `404` when the PDF is absent or FileStation is not configured and `502`
when Synology fails while opening the file. Files are relayed as streams, so
large booklets are not buffered in memory.

### Session endpoints

`GET /api/session` returns `{ "authenticated": boolean, "account": string | null }`
for the browser's current DSM session.

`POST /api/session/login` accepts JSON `{ "username": "...", "password": "..." }`,
verifies the credentials with Synology, and sets an HttpOnly `mw_session`
cookie. Returns `{ "authenticated": true, "account": "..." }`. Incorrect
credentials return `401` with an `error` message; 2FA accounts are rejected.
Passwords are not written to disk or echoed back.

`POST /api/session/logout` destroys the server-side session and clears the
cookie.

### `GET|HEAD /api/stream/:musicId`

Streams one track for the native player. Requires a signed-in `mw_session`.
`musicId` is the track's `music.id`; the server maps it to the Audio Station
song id (`music_<track.id>`) and proxies `AudioStation/stream.cgi`. `Range` and
`If-Range` are forwarded and `206`/`Content-Range`/`Accept-Ranges` are passed
back, so seeking works. Unknown tracks return `404`, an unsigned session `401`,
an out-of-range request `416`, and a DSM failure `502`. Responses are
`Cache-Control: private, max-age=3600`.

### `GET /album/:key` and `GET /playlist/:key`

SPA entry points for shared entity links. They return the app shell as HTML
(`Cache-Control: no-cache`) with per-URL social metadata when the key is
syntactically valid, and an HTML `404` page otherwise. Album keys that no longer
exist return `404` once the library is ready, and personal playlist paths
return `404` unless the owner is signed in. The browser restores the album
dialog or playlist detail from the path; see [Social cards](#social-cards).

### `GET /play/:key`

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

### `GET /play/track/:id`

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

## Project layout

```
happy-trails/
├── src/
│   ├── server/
│   │   ├── about.ts      package.json metadata for the Help dialog
│   │   ├── app.ts        Express routes and static files
│   │   ├── artists.ts    Configurable multi-artist parser
│   │   ├── buildLog.ts   JSONL index-build timing and resource logger
│   │   ├── artwork.ts    FileStation PDF listing and original-cover lookup/streaming
│   │   ├── config.ts     Environment configuration
│   │   ├── covers.ts     Bounded cover cache and cover lookup
│   │   ├── db.ts         Pool and SQL queries
│   │   ├── dsm.ts        Synology login, covers, FileStation, audio, and web-player client
│   │   ├── index.ts      Startup and shutdown
│   │   ├── indexMeta.ts  Build metadata and index reuse signature
│   │   ├── library.ts    Index lifecycle, rebuilds, and change detection
│   │   ├── playback.ts   Native stream proxy and Audio Station handoff
│   │   ├── pins.ts       AudioStation pin normalization and playlist pin resolution
│   │   ├── playlists.ts  AudioStation playlist listing, tracks, and smart-query translation
│   │   ├── regions.ts    Country/region tag detection
│   │   ├── search.ts     Folding, album keys, and title normalisation
│   │   ├── searchQuery.ts  Fielded search expression parser
│   │   ├── shareMeta.ts  Per-URL Open Graph/Twitter metadata for the shell
│   │   ├── sqlite.ts     SQLite schema, bulk load, and query layer
│   │   └── userSessions.ts  Per-browser DSM sign-in sessions
│   ├── client/
│   │   ├── api.ts        API client
│   │   ├── dom.ts        Safe createElement helper
│   │   ├── format.ts     Duration/date formatting
│   │   ├── linkify.ts    Plain-text comment URL linkification
│   │   ├── main.ts       State, rendering, and events
│   │   ├── lightbox.ts   Shared full-size cover lightbox
│   │   ├── map.ts        Lazy-loaded Leaflet map, cover pins, and full-screen
│   │   ├── pageLoader.ts Fetch enough pages to restore pagination on refresh
│   │   ├── player.ts     Footer player, preload/advance, queue, and persistence
│   │   ├── queueSource.ts  Play all source cursor and sliding-window arithmetic
│   │   ├── share.ts      Web Share API with clipboard/legacy-copy fallback
│   │   └── urlState.ts   Entity path parsing and canonical URL builders
│   └── shared/
│       ├── equalEarth.ts    Equal Earth projection formulas
│       ├── placeCatalog.ts  Manual cities/regions/overrides and non-place denylist
│       ├── placeLookup.ts   Catalog + generated country lookup resolution
│       ├── text.ts       Folding and region keys shared with the browser
│       ├── types.ts      Shared API types and sort keys
│       └── urlKeys.ts    Playlist key encoding shared by browser and server
├── public/
│   ├── index.html
│   ├── share-default.png  Default 1200×630 social-card image
│   ├── trail-ends.webp   Illustration used by the HTML 404 page
│   ├── styles.css        App stylesheet, linked after the generated vendor CSS
│   ├── client/           Generated esbuild bundle (main.js) and vendor CSS
│   └── map/              Generated country lookup and Natural Earth basemap
├── tests/
│   ├── api/              Express endpoint tests
│   ├── artwork/          FileStation path-mapping tests
│   ├── client/           Pure queue-source/window tests
│   ├── config/           DSM frontend URL parsing tests
│   ├── search/           Parser and SQLite search tests
│   ├── ui/               Playwright browser tests
│   ├── fixtures/         Synthetic album/track data and UI fixture server
│   └── helpers/          Test server, HTTP helpers, and test env isolation
├── Caddyfile            Optional LAN reverse proxy with streaming support
├── docs/native-playback.md  Native playback design, API findings, and stages
├── .github/workflows/    CI: lint, typecheck, backend and UI tests
├── eslint.config.js      ESLint flat config
├── playwright.config.ts  Fixture-server-backed browser tests
├── scripts/audit-places.mjs  Live region-tag/place-catalog audit
├── scripts/build-client.mjs  esbuild bundle, vendor CSS, and license notices
├── scripts/build-place-data.mjs  Natural Earth lookup and basemap generator
├── scripts/dev.mjs       Runs the client bundler, typecheck, and server watchers
├── tsconfig.test.json    Typechecks the test suite
└── .env.example
```

Cover Flow uses the MIT-licensed
[@northstarxyzz/coverflow](https://github.com/NorthStarXyzz/coverflow)
component. esbuild bundles it and its stylesheet into
`public/client/main.js` / `main.css`; the build also writes the dependency
license and third-party notices to `public/third-party-notices.txt`.

## Operational notes

- The app only issues `SELECT` queries against PostgreSQL; it writes only its
  SQLite search index, which is rebuilt from PostgreSQL and safe to delete.
- The index contains every album and every track. The sum of the per-album
  track counts is checked against the inserted track rows at build time.
  Measured on a 410k-track library: about **373 MB on disk**, **~43–46 s total
  worker build**, **~560–600 MB peak build RSS**, and **~75 MB steady process
  RSS**; the OS page cache holds the file and is reclaimable. With
  `INDEX_DB_DIR=:memory:` the index uses ~373 MB of process memory and peaks
  around **920 MB RSS**. A rebuild keeps the old snapshot alive while building
  the new one; on disk that means two files (~750 MB) and in memory two
  databases. Re-measure after schema or build-path changes.
- In file-backed mode the build runs in a worker thread, so the HTTP event loop
  stays responsive. When a persisted index is reused, `/api/status` is ready
  immediately; only the first-ever build (or a missing/incompatible file)
  reports `ready:false` and returns `503` until the worker build finishes. A
  change-triggered rebuild serves the old snapshot throughout. `:memory:` mode
  builds in the main thread and is never reused.
- Change checks are serial: the next check starts `LIBRARY_CHECK_MS` (default
  60s) after the previous check and any rebuild finish, not on a fixed wall
  clock, so a long rebuild delays the next check instead of overlapping it.
- Open pages poll `/api/status` every 30s and reuse the old snapshot until the
  user clicks the enabled Refresh control. A rebuild failure leaves the old
  snapshot in place and is reported through `error`.
- Static files are served with ETags. JSON API responses use `Cache-Control:
  no-store`; cover images use a one-day private browser cache, and artwork
  availability uses five minutes.
- Covers require the `track` table and, if configured, the optional DSM
  service account. Artwork PDFs require that account plus FileStation read
  access to the music share. Playback requires the `track` table, a `DSM_URL`,
  and each user's own DSM sign-in. If the NAS is unreachable, cover requests
  fail (the UI keeps its generated placeholders), the Artwork button stays
  hidden, the native player reports the failure in the header error banner, and
  the Audio Station fallback shows an HTML error page; the rest of the app is
  unaffected.
- Sign-in sessions live in server memory with an 8-hour idle TTL, renewed by
  authenticated activity; restarting the server signs everyone out. Passwords
  are kept in memory (inside the user's DSM client) so expired tokens can be
  renewed, but are never written to disk, logged, or returned to the browser.
  Two-factor-authenticated DSM accounts are not supported.
- The sign-in form sends credentials to this Node server. It binds to
  `127.0.0.1` by default; if you expose it on a LAN, put it behind HTTPS (for
  example a reverse proxy) and do not send DSM passwords over plain HTTP.
- Native playback depends on the browser's codecs. The library is almost
  entirely FLAC and MP3, which play in current Chromium and Firefox. WMA files
  (about 0.08% of the library) are not playable natively; use the Audio Station
  fallback for them. No server-side transcoding is performed.
- The Audio Station fallback replaces Audio Station's web-player queue under
  the signed-in user and supports up to 8192 songs. The browser opening Audio
  Station must also be signed into DSM as that same user to see the queue.
  Browsers may require one press of Audio Station's Play button because they
  block autoplay.
- `GET /play/:key` changes playback state. Do not expose it to untrusted users
  without adding authentication.
- TLS certificate verification for the NAS is disabled by default because DSM
  ships a self-signed certificate. Enable it with
  `DSM_TLS_REJECT_UNAUTHORIZED=true` if your NAS has a trusted certificate.
- The server binds to `127.0.0.1` by default because the catalogue may expose
  personal library metadata. Set `HOST=0.0.0.0` deliberately if LAN access is
  wanted.
