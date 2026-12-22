# Development

## Development workflow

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
├── docs/                 Technical documentation (see Documentation in README)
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

