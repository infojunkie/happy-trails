# Happy Trails

Bringing back the joy of discovery into a Synology music collection!

Happy Trails is a read-only web app for browsing and searching a Synology DSM
music collection stored in the `mediaserver` PostgreSQL database. It combines
intelligent indexing, fast full-text and facet search, album artwork and booklet access,
Audio Station playlists and pins, and robust native in-browser playback for an enjoyable
music listening and discovery experience.

## Main features

- Persistent SQLite search index with fast album/track/artist search, fielded
  and boolean queries, whole-word `=` terms, accent/ligature/Arabic folding,
  and phrase-first fallback to all-words AND.
- Genre, region, and series facets with Match any/all modes, searchable lists,
  and active-filter pills.
- Albums, Tracks, and Artists result modes.
  <p>
    <img src="docs/screenshot-tracks.png" alt="Track listing on desktop" width="600">
    <img src="docs/screenshot-tracks-mobile.png" alt="Track listing on mobile" width="160">
  </p>
- **Playlists:** live Audio Station personal, shared, and pinned playlists with
  smart-playlist query click-through, album-style track rows, paging, and Play
  actions.
  <p>
    <img src="docs/screenshot-playlists.png" alt="Playlists view on desktop" width="600">
    <img src="docs/screenshot-playlists-mobile.png" alt="Playlists view on mobile" width="160">
  </p>
- **Pins:** signed-in-only grid of Audio Station album, artist, and genre pins
  in pin order, intersected with the current search and filters, with Play
  actions.
  <p>
    <img src="docs/screenshot-pins.png" alt="Pins view on desktop" width="600">
    <img src="docs/screenshot-pins-mobile.png" alt="Pins view on mobile" width="160">
  </p>
- Grid, Cover Flow (with full-screen slideshow), and World map album views
  over an offline Natural Earth basemap.
  <p>
    <img src="docs/screenshot-albums.png" alt="Albums grid on desktop" width="600">
    <img src="docs/screenshot-albums-mobile.png" alt="Albums grid on mobile" width="160">
  </p>
  <p>
    <img src="docs/screenshot-coverflow.png" alt="Cover Flow view on desktop" width="600">
    <img src="docs/screenshot-coverflow-mobile.png" alt="Cover Flow view on mobile" width="160">
  </p>
  <p>
    <img src="docs/screenshot-map.png" alt="World map view on desktop" width="600">
    <img src="docs/screenshot-map-mobile.png" alt="World map view on mobile" width="160">
  </p>
- Album dialog with full or matching track lists, composer and tag details,
  merged multi-CD grouping, comments, PDF artwork pills, and cover lightbox.
  <p>
    <img src="docs/screenshot-album.png" alt="Album dialog on desktop" width="600">
    <img src="docs/screenshot-album-mobile.png" alt="Album dialog on mobile" width="160">
  </p>
- Native browser player with a paged, lazily refilled queue, preloaded next
  track, seek/volume/restart controls, keyboard shortcuts, OS media controls,
  screen wake lock, and resume across reloads and server outages.
  <p>
    <img src="docs/screenshot-player.png" alt="Player footer on desktop" width="600">
    <img src="docs/screenshot-player-mobile.png" alt="Now Playing view on mobile" width="160">
  </p>
  <p>
    <img src="docs/screenshot-queue.png" alt="Play queue on desktop" width="600">
    <img src="docs/screenshot-queue-mobile.png" alt="Play queue on mobile" width="160">
  </p>
- Per-user Synology DSM sign-in with token-only persisted sessions across
  server restarts and graceful session-expiry recovery.
- Proxy and cache for Audio Station covers, original covers, and FileStation
  PDF booklets, with generated placeholders when artwork is missing.
- Search dialog with syntax help, clickable examples, recent-search history,
  keyboard shortcuts, and a Help/About dialog.
- Shareable URL state, social cards/Open Graph metadata, and Back/Forward
  history for searches, filters, and album dialogs.
- Background library change detection with atomic worker rebuilds and an
  enabled Refresh indicator when the snapshot is stale.
- Responsive, keyboard-accessible light/dark interface, including the mobile
  player and full-screen queue.
- Read-only PostgreSQL access with Docker, NAS helper-script deployment, and an
  extensive Playwright/Node test suite.

## Getting started

Requires Node.js 24 or newer and read access to the PostgreSQL `mediaserver`
database (`music` table; `track` is optional for playback mapping). A Synology
DSM URL and account are optional for browsing and required for covers,
artwork, playlists, pins, and playback. See
[Configuration](docs/configuration.md) for all environment variables.

A minimal `.env`:

```dotenv
DATABASE_URL=postgres://mediaserver:secret@localhost:5432/mediaserver
# Or use PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD (or ~/.pgpass).

# Optional Synology DSM integration:
# DSM_URL=https://nas.example:5001
# DSM_USER=service-account
# DSM_PASS=secret
```

Install, build, and start:

```bash
npm install
cp .env.example .env   # then edit the database connection and optional DSM settings
npm run build
npm start
```

Open <http://127.0.0.1:3000>. For live development run `npm run dev`. More setup
details are in [Configuration](docs/configuration.md) and
[Deployment](docs/deployment.md); tests and source layout are in
[Development](docs/development.md).

## Documentation

| File | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System overview, data flow, album metadata/artwork, place catalog/map data, social cards, sign-in/session model, playback integration, and data notes |
| [docs/ui.md](docs/ui.md) | Detailed browser behavior: features, views, album dialog, playlists/pins, recent searches, navigation history, and search syntax |
| [docs/api.md](docs/api.md) | HTTP API reference, request/response shapes, query parameters, session and playback endpoints |
| [docs/configuration.md](docs/configuration.md) | Requirements, DSM settings, and the complete environment-variable reference |
| [docs/deployment.md](docs/deployment.md) | Docker image and Compose usage, NAS helper script, persistent storage/session volumes, and reverse-proxy setups |
| [docs/development.md](docs/development.md) | Development workflow, test commands and coverage, CI, and project layout |
| [docs/operations.md](docs/operations.md) | Runtime notes, caching, dependency failures, TLS/bind safety, and playback limitations |
| [docs/sqlite-index.md](docs/sqlite-index.md) | SQLite index storage, schema, search/folding rules, artist parsing/allowlists, query layer, build/publication, change detection, and boundaries |
| [docs/native-playback.md](docs/native-playback.md) | Native playback design, Audio Station stream findings, architecture, stages, and corner cases |
| [docs/security-audit.md](docs/security-audit.md) | Security audit findings, fixed mitigations, hardening observations, and proof-of-vulnerability tests |
| [docs/mediaserver.sql](docs/mediaserver.sql) | Reference schema dump for the PostgreSQL `mediaserver` source tables |
| [docs/features/artist-aliases.md](docs/features/artist-aliases.md) | Planned artist and composer alias support (phases, index impact, open decisions) |
| [docs/features/differential-reindexing.md](docs/features/differential-reindexing.md) | Incremental `mdate`/`id` differential reindexing, fallbacks, and caveats |
| [docs/features/fuzzy-search.md](docs/features/fuzzy-search.md) | Planned fuzzy-search fallback, SQLite capability research, parameters, and prototype benchmarks |
| [docs/features/offline-mode.md](docs/features/offline-mode.md) | Planned offline mode: cached index in the browser, connectivity UI, app shell, and audio caching/playback continuity |
| [docs/features/playlist-query.md](docs/features/playlist-query.md) | Planned server-side playlist + search-query integration |
