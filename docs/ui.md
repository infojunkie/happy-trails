# User interface and features

This document describes the browser-facing behavior: browsing and search,
album views and dialogs, playlists and pins, URL/history behavior, keyboard
shortcuts, and sharing. For playback internals see
[Native playback](native-playback.md); for search/index internals see
[SQLite search index](sqlite-index.md); for HTTP endpoints see [API](api.md).

## Features

Screenshots (desktop and mobile) are shown alongside the main features in the
[README](../README.md#main-features).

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
  (including the labels) remain searchable. Raw titles listed in
  `ALBUM_ALLOWLIST_FILE` keep the full literal title and are never treated as
  merged discs (for example `Verve Remixed // The Hits`).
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
  appends `albumartist:=="<name>"` to the current search (wrapped in parentheses
  when needed) and switches back to Albums; Play queues the current search
  combined with the album artist. The card's album and track counts match the
  results of applying that `albumartist:==` filter to the current search.
  Clicking a card whose album artist is already a top-level `albumartist:==`
  constraint in the current search leaves the query unchanged instead of
  duplicating the exact term; a substring or whole-word `albumartist:` term
  does not satisfy it. `artist:` remains the broader credit search that also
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
  previous/next, seek, elapsed/remaining time, cover and metadata, volume/mute,
  keyboard shortcuts, OS media-session controls, and an editable play queue.
  Play controls are always visible; clicking one while signed out opens the
  sign-in dialog and continues to playback after login. Album, playlist, and
  track Play start paged queues from the clicked context; **Play all** builds a
  lazily refilled queue from the current search results. The queue survives a
  page reload with resume intent, restores interrupted playback after a server
  outage or sign-in, and supports removing, reordering, clearing, and
  click-to-play. The queue keeps the playing row in view (centered where
  possible), and queue changes show a transient toast naming the album,
  playlist, artist, pin, or Play all context (four seconds; repeated actions
  reuse the same toast). The footer appears once signed in and playback starts;
  its metadata line has clickable artist and album links while queue rows stay
  plain text. Failures stop on the failed track and appear in the header
  banner; an unreachable server is reported as a connection error. Clicking
  the album-dialog or footer cover opens the full-size lightbox (X, Escape, or
  the backdrop dismisses it; the original cover is used when available,
  falling back to Audio Station's 480px cover). Tracks the browser cannot
  decode carry an unsupported-format warning and can use the Audio Station
  fallback when enabled. See [Native playback](native-playback.md) for the
  full queue, stream, error, lightbox, and recovery design.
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
  album after the last. Album pages are merged by key so overlapping pages
  never produce duplicate cover IDs; repeated IDs are dropped silently as
  normal pagination drift, while genuinely invalid items are reported in the
  header banner and skipped so the slideshow continues. Opening an
  album pauses the slideshow; closing the dialog resumes it. Exiting
  full-screen stops it. While full screen, the carousel holds the shared
  screen wake lock (when `SCREEN_WAKE_LOCK_ENABLED` is true), independent of
  the player's hold. The choice is remembered in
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
  operators. The field names there are clickable: clicking one applies
  `field:` at the current selection or caret. If the selection includes a
  field name, or the caret targets a term that already has a field (including
  within or at either edge of the field name), that field name is replaced —
  including aliases — instead of adding another prefix. Otherwise, a
  selection gets the prefix in front of it, wrapped in quotes when it
  contains whitespace and is not already inside a quoted phrase. With no
  selection, the term containing the caret, right in front of it, or right at
  its last character is prefixed; a caret in the gap before a later term
  targets that next term (operators and parentheses are skipped), and a caret
  beyond the last term appends the field at the end with the caret ready. The
  other footer controls are clickable too: `=word` applies the whole-word `=`
  prefix with the same selection/caret rules as field names, and `="…"` does
  the same but always quotes the targeted word or phrase. `==word` and
  `=="…"` apply the whole-field `==` prefix with the same rules; either
  equality button replaces an existing `=` or `==` prefix on the targeted term
  instead of nesting it. `AND`/`OR` insert
  before the keyword when the caret is within or in front of it and after it
  otherwise (a selection gets the operator before it); `NOT`, `"…"`, and
  `( )` wrap the targeted keyword or selection as `NOT(…)`, `"…"`, or `(…)`.
  The history arrows are two buttons that step through recent searches like
  the Up and Down keys.
- Fielded search syntax: `album:"abbey road" artist:beatles`,
  `track:"come together"`, `genre:"Jazz" region:"Brazil"`, `composer:jobim`,
  `serie:"Rock Candy"`, combined with `AND`, `OR`,
  `NOT(...)`, implicit AND, and parentheses. Prefix a value with `=` for a
  whole-word match (`=road`, `="abbey road"`, `artist:=beatles`,
  `album:="abbey road"`), and with `==` for whole-field equality
  (`album:=="abbey road"`, `track:=="Come Together"`,
  `artist:=="The Beatles feat. Eric Clapton"`,
  `albumartist:=="Ketama"`); they compose with `AND`/`OR`/`NOT`. `=` does not
  match substrings inside longer words. `NOT(...)` excludes a
  parenthesized expression and requires the parentheses, so a literal word
  `NOT` stays searchable. Quoted values are matched as contiguous
  phrases. A query made only of plain keywords is treated as one phrase; use
  `AND` to combine independent words. The `?` button beside the search control
  opens a collapsible **Help** dialog with **Keyboard shortcuts**, **Search
  syntax**, and **About Happy Trails** sections, including clickable examples,
  the package version with the index schema version (for example
  `4.19.0 · schema 23`), package author/contributor links, and a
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
  runs a top-level search. Track titles in the dialog, Tracks results, and
  playlist rows are links that run whole-word `track:="…"` searches using the
  title text before the first complete `[…]` group; unclosed brackets or a
  bracketed-only opening fall back to the full title so every title remains
  clickable. Each title is also split into separate clickable parts around the
  exact separators ` = `, ` / `, and `: ` (spaces included, and not inside
  brackets), with the separators kept as plain display text. Parentheses also
  separate parts and their enclosed text is clickable. In Tracks results
  the cover and album name still open the album dialog. When a track has genre
  or region tags beyond the set shared
  by every track in the album, those specific tags appear as clickable pills
  under the track title, while the album header keeps the full union. When a
  search narrows the tracks, the dialog defaults to matching tracks and offers
  a **Matching tracks / Show all** toggle; if every track matches, the toggle
  is omitted. If no single track satisfies the whole query (for example an
  album-level match assembled from different tracks’ artists or composers),
  tracks matching any positive query term are included as matching; when at
  least one track matches the full query, only those full matches are marked.
  Album Play follows the current toggle state. When an album's raw titles
  carry a ` // <disc label>` suffix, the dialog groups labeled tracks by label
  and shows the label as the section heading; tracks without a label group by
  disc and show `Disc N`. A labeled source spanning multiple discs shows both
  its label heading and `Disc N` subheadings. Section headings appear in both
  the Matching tracks and Show all views whenever the album has more than one
  section, or when a single labeled source spans multiple discs. When a disc
  or source heading is shown and that disc has its own cover file, a clickable
  cover thumbnail appears immediately before the heading label, but only when
  that disc's cover differs from the main album cover; clicking it opens the
  cover lightbox for that disc (`Album — Disc label`). A disc without a
  distinct cover file, or whose cover matches the album cover, omits the
  thumbnail altogether.
- The album dialog header shows a pill for each series the album belongs to,
  on the same wrapping row as the genre/region tags, after the regions.
  Clicking a pill activates the series facet, adding `serie:"<name>"` to the
  current search.
- Track comments are aggregated across an album's tracks, deduplicated, and
  shown in the album dialog header above the tag and series pills. Absolute
  `http(s)` URLs inside comments are clickable and open in a new tab.
- Album covers from Synology AudioStation, proxied and cached by the server.
  Albums without covers keep the generated gradient/initials cover.
- A pill for every PDF in the album folder and its child folders, recursive;
  root PDFs are labelled with the filename minus its extension, while child
  PDFs are prefixed with their relative subfolder (`CD2 1982 — Booklet`).
  The server lists the folders through Synology FileStation and streams each
  PDF to the browser, which opens it with its normal PDF viewer.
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

## Recent searches

The search dialog keeps the last `SEARCH_HISTORY_LIMIT` explicit searches
(default 50) in the browser's localStorage under
`happy-trails.search-history`, newest first. Queries submitted from the dialog,
artist/composer links, help examples, and filter chips are recorded; facet
selections, URL restores, and Back/Forward are not. Duplicates are removed
case-insensitively, keeping the most recent casing, and each query is capped at
200 characters. In the dialog, `↑` recalls older entries and `↓` moves newer;
`↓` past the newest restores the draft that was in the input. The list is
stored only in that browser. Set `SEARCH_HISTORY_LIMIT=0` to disable it.

## Navigation history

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

The browser tab title follows the current view and appends `— Happy Trails` to
every non-front-page title: the open album dialog shows
`Album — Artist — Happy Trails`, a shared playlist detail shows
`<name> — Happy Trails` (generic/personal playlists show
`Playlist — Happy Trails`), Pins mode always shows `Pins — Happy Trails`, a
search shows `<query> — Happy Trails`, and the front page/default listing stays
`Happy Trails`. Closing the album dialog, clearing the search, or resetting
with the brand updates the title immediately.

Playlist details live at `/playlist/<key>`, where `<key>` is the URL-safe
base64url form of the playlist id. Legacy
`?view=playlists&playlist=<id>` links are rewritten to that path on load.

## Search syntax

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

Prefix a term value with `=` to require complete words (ignoring case,
accents, ligatures, and punctuation) rather than a substring: `=road`,
`="abbey road"`, `artist:=beatles`,
`album:="abbey road"`, `track:=guitar`. A quoted phrase must match complete
adjacent words, and the operator works with fields, parentheses, and
`AND`/`OR`/`NOT(...)`. It adds whole-word matching to substring fields,
including `albumartist:`; it has no additional effect on fields that are
already exact (`genre:`, `region:`, `serie:`).

Prefix a term value with `==` to require whole-field equality:

- `album:==` and `track:==` compare the normalized display album title and
  track title exactly (`album:=="abbey road"`, `track:=="Come Together"`).
  Raw source titles are not matched by `album:==`.
- `artist:==`, `albumartist:==`, and `composer:==` parse both the query value
  and the tag into names using the same artist/composer parsing rules as the
  index, then match when one credit tag contains every parsed query name.
  Extra names on the tag are allowed, so `artist:=="The Beatles"` matches a
  collaboration credited to `The Beatles feat. Eric Clapton`, and
  `albumartist:=="Ketama, Toumani Diabaté, Danny Thompson"` matches
  *Songhai* as does `albumartist:=="Ketama"`. In Tracks mode, `artist:==`
  checks the track's `artist` tag and falls back to `album_artist` only when
  the track artist is empty; in Albums mode it checks the album-artist credit
  or any one track's artist credit, never combining identities across tracks.
- `genre:==`, `region:==`, and `serie:==` behave like `=` (they are already
  exact).
- Bare/`all` `==` matches when any single indexed value satisfies that
  field's `==` rule.

`==` ignores case, accents, ligatures, and punctuation. Terms with `==` never
use the plain-keyword phrase fallback.

| Field | Matches |
| --- | --- |
| `album` | Merged album title and all raw source titles. In Tracks mode (and the album dialog's track filter), matches each track's own album display title and raw source title. `album:==` matches only the normalized display album title. |
| `artist` | Effective album artist, parsed artists, and track-level artists in Albums mode; the track artist or album artist in Tracks mode. `artist:==` matches parsed identities on one credit line as described above. |
| `albumartist` | Parsed album artist only, matched like `artist:` but excluding track-level guest credits (`albumartists`, `album_artist`, and `album-artist` are aliases). `albumartist:Beatles` matches *The Beatles*; `albumartist:=="The Beatles"` matches the exact parsed identity; `albumartist:=="Ketama"` matches albums whose album-artist credit contains Ketama. |
| `track` | Track titles. In Albums mode, returns albums that contain a matching track. `track:==` requires the whole normalized title to match. |
| `genre` | Genre tags, excluding country/region tags, matched exactly (`genres` is an alias). |
| `region` | Country/region tags from the genre column, matched exactly (`regions` is an alias). |
| `serie` | Series/label names from `{...}` groups split on `/`, the first matching `SERIES_ALLOWLIST_FILE` entry for a title without braces, and (in Tracks mode) a track's `TRACKS_FOLDERS` series. Matched exactly. Albums whose title contains a `SERIES_DENYLIST` entry are omitted entirely. `label` is an alias. |
| `composer` | Composer tag values from the FLAC/ID3 metadata (`composers` is an alias). `composer:==` parses the value into composer names and matches when one composer tag contains every name. |
| `all` / `any` | All indexed fields, equivalent to a bare term. Bare/`all` `==` matches any single indexed value using that field's `==` rule. |

In Tracks mode, terms are evaluated per track. `genre:` and `region:` match
each track's own tags, while `serie:` matches the album's series or the
track's folder series. `albumartist:` matches the album's parsed album artist
text (so all tracks of that album match). `artist:==` checks only the track's
`artist` tag, falling back to `album_artist` only when the track artist is
empty. Because `albumartist:` matches a subset of the credits covered by
`artist:`, `artist:X albumartist:X` resolves to the album-artist result;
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
album:=="abbey road"
track:=="Come Together"
artist:=beatles
artist:=="The Beatles feat. Eric Clapton"
artist:beatles OR artist:stones
albumartist:=="Miles Davis"
genre:"Jazz" region:"Brazil"
composer:"Antonio Carlos Jobim"
serie:"Rock Candy"
(album:road OR album:street) artist:beatles
track:"Freddie Freeloader"
NOT(album:"abbey road")
artist:beatles NOT(genre:"Jazz")
```

Unknown field names are treated as ordinary text, so titles containing colons
still work. An incomplete or malformed expression, including a `NOT` without
its closing parenthesis, falls back to the previous all-field token search.
