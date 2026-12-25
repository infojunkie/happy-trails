# Time facet and timeline view

Status: **Proposed** — planning only; no implementation yet.

## Goal

Add a **time-oriented facet** and a **Timeline view** for albums.

Album time classification uses these sources, in addition to the usual release
year tag:

1. **Release year tag** — the album's `music.year` value.
2. **Decade genre override** — a genre label of the form `19X0s` / `20X0s`
   (for example `1960s`, `1970s`, `2000s`) overrides the release year.
3. **2-in-1 release names** — a release whose raw title has the form
   `album 1 (year 1) + album 2 (year 2) + …` is classified under every
   parenthesized year on the release instead of the album release year tag.

The Timeline view presents albums along a time dimension: **decades are
highlighted**, and **years are the individual units** inside them. It should
work with the existing search, facets, album dialog, and album playback
actions.

## How album time data works today

- `music.year` is a per-track column. `ALBUM_QUERY` in
  [`src/server/db.ts`](../../src/server/db.ts) computes
  `MIN(m.year) FILTER (WHERE m.year BETWEEN 1 AND 9999)` per raw album title and
  effective album artist; the accumulator keeps the minimum across raw titles
  merged into an album. The result is `albums.year` and is exposed as
  `AlbumSummary.year`.
- `music.genre` is split by `splitGenreLabels()` on commas, slashes, and plus
  signs. Non-region labels become genres in `album_genres` / `genres` and in
  FTS search text; year-like labels such as `1980s` currently become ordinary
  genre entries.
- Raw album titles are grouped by `ALBUM_QUERY` and stored in `album_sources`.
  Display titles are normalized by `normalizeAlbumName()`, which strips a
  trailing ` // …` disc/suffix; 2-in-1 parsing must therefore inspect the raw
  source titles, not only `albums.album` (for example
  `Caymmi amor e mar // CD7 … (1986) + Família Caymmi (1987)` loses the first
  year if only the normalized title is parsed).
- Album views are grid, Cover Flow, and World map. Search fields are defined in
  [`src/shared/searchFields.ts`](../../src/shared/searchFields.ts); facets are
  served by `/api/genres` and rendered in the sidebar; URL state is kept by the
  existing client routing.
- The SQLite index is built and incrementally updated from the same source
  snapshot; adding mapping tables and facet counts fits the existing
  `genres`/`regions`/`series` pattern and incremental affected-album recompute.

## Reference-library observations

Measurements from the local reference snapshot (2026-12-23) to ground the
feasibility and edge-case assessment:

| Observation | Count / detail |
| --- | --- |
| Raw album groups (`album`, effective album artist) | 34,485 |
| Indexed album rows | 33,542 total, 7,410 `track_only` (hidden from Albums view) |
| Album groups with at least one decade genre label | 946 (2.7%); 768 single-decade, 178 multi-decade |
| Distinct genre strings containing decade labels | 299; 25,685 track rows |
| Raw album titles | 32,302 distinct |
| Raw titles containing a parenthesized 4-digit year `(YYYY)` | 260 |
| Raw titles with `+` and at least two parenthesized years | 208 |
| Raw titles with `+` and only one parenthesized year | 14 |
| Source rows with `year = 0` | 4,632 (treated as no year) |
| Index albums with `year IS NULL` | 4 |
| Album index year range | 1947–2026 (no values outside 1900–2030) |
| Album groups whose track rows disagree on `year` | 37 |

Observed shape examples:

- Multi-decade genres are common: `Pop, 1980s, 1990s, France`,
  `Pop, Rock, 1970s, 1980s`, `Chanson, France, 1900s, 1910s, 1920s`.
- 2-in-1 titles usually match the requested form, often with a trailing
  compilation tag:
  - `Chega de saudade (1959) + O amor, o sorriso e a flor (1960) + João Gilberto (1961)`
  - `Djavan (1978) + Seduzir (1981) {2 em 1}` (tagged release year 2003)
  - `Berry Is On Top (1959) + St. Louis To Liverpool (1964) [2008 MFSL Edition]`
- Some titles place the year before the title or omit one year:
  - `Child Of The Novelty + (1973) Maxoom + (1975) Strange Universe [1995 Edition]`
  - `A Song For The Children + (1979) Exotic Mysteries` (only one year)
- Non-2-in-1 title years exist (`Boca Livre (1981)`,
  `Elis (1972) [2021 Edition]`), and `Four Classic Albums: … (1957-1962)`
  uses a range rather than individual years.
- Titles such as `Red Hot + Riot [2022 Deluxe Edition]` contain `+` but no
  parenthesized years and should not be treated as 2-in-1.

## Proposed classification model

The index should derive per-album values from the source snapshot:

```text
timeYears(album)    = ordered, unique years the album is classified under
timeDecades(album)  = ordered, unique decades the album is classified under
```

`timeYears` can be empty when an album has only decade-level information.
`timeDecades` is always the union of decades derived from `timeYears` plus any
decade-only classification.

### Recommended precedence

For each album, resolve in this order:

1. **2-in-1 raw release-name years**, when the parser finds at least two
   valid parenthesized years in a `+`-separated release name:
   - `timeYears` = all unique parsed years;
   - `timeDecades` = the decades of those years;
   - ignore the album release year tag for time placement.
2. **Decade genre override**, when no 2-in-1 years apply and the album has
   explicit decade labels:
   - `timeDecades` = all distinct decade labels;
   - `timeYears` = empty (the decade overrides the release year tag);
   - the album appears in the decade band's **decade-only** unit in the
     Timeline.
3. **Release year tag**, when neither override applies:
   - `timeYears` = `[year]` when the album has a valid year (currently 1–9999,
     with `0`/NULL treated as undated);
   - `timeDecades` = `[decade(year)]`.
4. **Undated**, when none of the above yields a time value:
   - both lists empty.

Open question: whether an explicit decade genre should also override a
2-in-1 title's years, or whether the 2-in-1 years should win as recommended
above. The title years are more precise, so the recommendation is to keep
them when present.

### Decade-label parsing

- Reuse `splitGenreLabels()` (`[,/+]` separators) and inspect each resulting
  label.
- Match an exact decade label: `^(?:19|20)\d0s$` case-insensitively, normalized
  to lowercase with a trailing `s` (`1960s`, `1970s`, `1980s`, `1990s`,
  `2000s`, `2010s`, `2020s`, and future `2030s`–`2090s`).
- Multiple matching labels on one album classify the album in **all** of
  those decades. The reference data has 178 such albums, so taking only the
  first or earliest label would lose information.
- Decide whether `1980s - 1990s` style range labels (not present in the
  reference sample) should be parsed as a range or ignored as non-matching.
- Decide whether decades should be stripped from the existing Genres facet and
  `genre:` search; see Open Questions.

### 2-in-1 title parsing

Proposed parser:

1. Work on the **raw source album titles** stored in `album_sources` (before
   `normalizeAlbumName()` strips `// …`).
2. Require a `+` release-name separator (for example `\s+\+\s+`).
3. Extract all parenthesized 4-digit years matching `\((\d{4})\)` (or a
   deliberately limited range such as 1900–2099).
4. Require at least **two distinct** year values before treating the title as a
   2-in-1 release. Keep the years in the order they appear, deduplicated.
5. Ignore trailing `{…}` / `[…]` edition/series labels after the final year;
   these are common in the reference data (`{2 em 1}`, `{Sucessos em Dose
   Dupla}`, `[2008 MFSL Edition]`).

The loose rule (`+` plus at least two parenthesized years anywhere in the
title) matches 208 reference titles. A stricter rule requiring every
`+`-separated segment to contain a year would reject legitimate releases such
as `Child Of The Novelty + (1973) Maxoom + …`, where the first album lacks a
year; that trade-off is an open question. Single-year titles without `+` are
not treated as 2-in-1; their release year tag remains the source of truth
unless the classification is extended later.

For a merged album with several raw source titles, collect matches across the
raw titles. Recommended: any 2-in-1 years replace the release year for that
album; explicit decade labels can still contribute only if the precedence
question above chooses to retain them.

### Worked classification examples

| Raw album / metadata | `timeYears` | `timeDecades` | Reason |
| --- | --- | --- | --- |
| `Kind of Blue`, year `1959`, no decade genre | `[1959]` | `[1950s]` | Release year tag |
| `Some Album`, year `1968`, genre `Pop, 1980s` | `[]` | `[1980s]` | Decade genre overrides release year |
| `Some Album`, year `2001`, genre `Jazz, 1960s, 1970s` | `[]` | `[1960s, 1970s]` | Multiple decade labels |
| `Djavan (1978) + Seduzir (1981) {2 em 1}`, year `2003` | `[1978, 1981]` | `[1970s, 1980s]` | 2-in-1 title years override release year |
| `Boca Livre (1981)`, year `1981` | `[1981]` | `[1980s]` | No `+`; ordinary release year |
| `Red Hot + Riot [2022 Deluxe Edition]`, year `2002` | `[2002]` | `[2000s]` | `+` but no parenthesized years |
| Untagged album, year `0`/NULL | `[]` | `[]` | Undated |

## Feasibility assessment

**Overall: feasible**, with the main complexity in classification rules and
UI presentation rather than database or query performance.

What already fits:

- Album aggregation already has the raw source-title set, merged genre labels,
  and the release year at build time. Classification can run in the same
  accumulator pass.
- Facet storage and filtering have a clear precedent (`genres`,
  `album_genres`, `regions`, `album_regions`), including incremental
  affected-album recomputation.
- Album sort/filter already uses SQLite indexes and expression-based facet
  predicates; adding year/decade predicates is small SQL.
- The reference data has only 946 albums with decade genre labels and 208
  candidate 2-in-1 titles, so classification changes affect a small fraction
  of the catalogue and are easy to inspect/test. Every album still needs at
  least a decade row derived from its year, roughly 33k small rows, which is
  modest compared with the existing index.
- The Timeline view can follow the existing album-view switch pattern and
  reuse album cards, cover loading, album dialogs, and lazy loading rather
  than introducing a new page.

Main costs and risks:

- Deciding precedence and parser edge cases before building the index tables;
  changing them later requires a schema/classification migration (full rebuild).
- Keeping `albums.year` (existing Released sort/display) distinct from
  multi-year/decade-only timeline classification, or deliberately changing the
  display/sort semantics.
- Timeline rendering must paginate/lazy-load buckets because the reference
  library has ~26k visible albums; rendering every cover once would be
  unnecessarily heavy.
- Existing decade labels currently appear in Genres; moving them to a Time
  facet changes facet counts and potentially saved `genre:` searches.
- Incremental reindexing must update year/decade mappings and counts when an
  album's title/genre/year changes, and schema version must bump.

## Proposed index, query, and API shape

These are planning-level sketches, not final schema.

### SQLite storage

Add per-album time mappings alongside the existing facet mappings:

```sql
CREATE TABLE album_years (
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  year     INTEGER NOT NULL,
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE album_decades (
  album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  decade   TEXT NOT NULL,              -- normalized "1970s"
  PRIMARY KEY (album_id, position)
) STRICT;

CREATE TABLE decades (
  key         TEXT PRIMARY KEY,        -- "1970s"
  name        TEXT NOT NULL,
  name_rank   INTEGER NOT NULL,
  album_count INTEGER NOT NULL
) STRICT;

CREATE INDEX album_years_by_year
  ON album_years(year, album_id);
CREATE INDEX album_decades_by_decade
  ON album_decades(decade, album_id);
```

- `album_decades` includes decades derived from exact years as well as
  decade-only overrides, so decade filtering and counts are one lookup.
- `decades` mirrors `genres`/`regions` for facet names and counts (or counts
  could be computed directly from `album_decades`).
- Keep `albums.year` as the release year tag for existing Released sorting and
  album display unless a separate decision changes it. Timeline buckets use
  `album_years` / `album_decades`; cards can show classified year(s) from the
  bucket header/badges.
- Bump `SCHEMA_VERSION` for the new tables; existing indexes rebuild once.
- Incremental apply deletes and reinserts the affected albums' year/decade
  rows and recomputes decade counts, just as it does genre/region mappings.
  Time mapping changes do not affect sparse rank families.

### Search syntax and facets

- Add fields such as `year:1975` and `decade:1970s` to the shared search field
  list, with aliases (`years`, `decades`).
- `year:` matches exact entries in `album_years`; `decade:` matches
  `album_decades`. Multi-select semantics for decades should follow the
  existing facet **Match any / Match all** behavior.
- The sidebar gains a **Time** facet: decade rows in chronological order with
  counts, expandable year chips/counts for the selected decade, an Undated
  option, and a way to select decade-only albums.
- Existing `genre:1980s` behavior needs an explicit compatibility decision:
  either keep matching decade labels in a legacy path, map `genre:` decade
  values to the time facet, or accept that they stop being genres after a
  documented migration.

### API and lazy loading

- Extend `AlbumSummary` with classified `years`/`decades` (or a compact
  `time` field) if cards need badges.
- Add a lightweight timeline summary endpoint, for example
  `GET /api/timeline?q=…` returning decade bands, nested year counts,
  decade-only counts, and undated counts for the current query/facets. Counts
  should reflect the active query if the timeline is search-aware.
- Load album cards **per year/decade bucket on demand** through the existing
  `/api/albums` query with an added `year:` or `decade:` constraint (and
  existing sort/page parameters). A year unit initially shows a few covers and
  a `+N more` affordance; expanding or scrolling loads the rest. This avoids
  inventing a second album-list endpoint while keeping the initial payload
  small.
- `Play all` for a year or decade uses the same filtered album/track query
  order, with duplicate suppression for multi-year albums if needed.

## Timeline view design

### Placement and controls

- Add a fourth album view mode, **Timeline**, to the existing Grid / Cover
  Flow / World map switch (clock/timeline icon), persisted like the current
  `happy-trails.album-view` preference.
- The existing search input, mode switch, active-filter chips, and album
  dialog remain usable. Search/facet changes refresh the timeline buckets.
- Timeline is chronological ascending by default (left-to-right / earlier to
  later); decide whether a newest-first toggle is needed.

### Layout

Recommended layout:

- A sticky **decade ribbon** at the top shows decade blocks with counts and a
  mini row of year ticks. Clicking a decade scrolls to that band or filters;
  the current visible decade is highlighted.
- Main area: **decade bands** stacked vertically. Each band header is tinted
  and displays the decade prominently, its album count, and a `decade-only`
  count. Within a band, **years are horizontal units** (1970, 1971, …, 1979),
  each with a year label, count, and compact cover stack.
- A decade-only leading unit holds albums classified by decade genre without
  an exact year. Multi-year/2-in-1 albums appear in each relevant year unit
  with an `also 1971`-style badge so duplication is understandable.
- Years with no albums remain visible as muted units to keep the ten-year
  rhythm, or collapse to narrow dividers if space is tight. `Undated` appears
  after the dated bands.
- On narrow screens, the sidebar facets collapse into the existing mobile
  filter affordance; the decade ribbon becomes horizontally scrollable and
  each decade's year units scroll horizontally with snap points. Cover stacks
  stay compact (two columns) and the bottom player remains fixed.
- Accessibility: the ribbon and year units are keyboard navigable with clear
  `aria-label`s; the selected decade/year is exposed as a pressed state; motion
  respects `prefers-reduced-motion`.

### Mockups

Desktop mockup (facets sidebar, decade ribbon, highlighted 1970s/1980s bands,
year units, decade-only and multi-year examples):

![Desktop timeline mockup](timeline-view/timeline-mockup-desktop.png)

Mobile mockup (horizontally scrollable decade ribbon and year units, compact
cards, fixed player):

![Mobile timeline mockup](timeline-view/timeline-mockup-mobile.png)

Mockup notes:

- The numbers and album titles in the mockups are illustrative placeholders;
  they show the intended layout and interaction state, not a count snapshot.
- The sidebar Time facet shows decade counts and expanded year chips for the
  active decade; multi-decade/multi-year albums can contribute to more than
  one row.
- The ribbon tick marks indicate years with albums; the highlighted block and
  band show the current chronological position.

## Edge cases

- **Multiple decade genres on one album** (178 reference groups): classify in
  every decade or choose a deterministic primary; counts would double-count
  the album in decade and decade/year totals.
- **Decade-only albums**: a decade genre overrides the year tag, leaving no
  exact year; decide whether to show them in the decade header/decade-only
  lane (recommended) or keep the release year as a placement hint.
- **2-in-1 titles with missing/misordered years**:
  `Child Of The Novelty + (1973) Maxoom + …` (segment without year);
  `+` with only one parenthesized year; duplicate years; 3+ albums; years in
  `[brackets]` or after the title; year ranges `(1957-1962)`.
- **Disc suffix and merged raw titles**: `normalizeAlbumName()` strips
  ` // …`; parse `album_sources` raw titles and combine all raw sources of a
  merged album.
- **False positives**: ordinary album titles containing `+` or a parenthesized
  year (`Red Hot + Riot`, `Boca Livre (1981)`, `Elis (1972) [2021 Edition]`).
- **Undated values**: `year = 0`, NULL, and out-of-range values (4,632 source
  rows have `0`; 4 albums have NULL year); show an Undated bucket or exclude
  from the timeline with a clear count.
- **Track year disagreement**: 37 album groups have differing track years;
  current `MIN(valid year)` policy should be confirmed or replaced with a
  well-defined album-year rule.
- **Relative century boundaries**: decades crossing 1990s→2000s and the future
  2020s/2030s; timeline range should come from data (or bounded to 1900–2090)
  and handle empty leading/trailing decades.
- **Future/ancient years**: out-of-numeric-range tags should not break axis
  layout; decide validation (for example 1800–2099) and quarantine exceptions.
- **Track-only albums**: `track_only` albums are hidden from the Albums view;
  timeline should exclude them and their decade counts unless explicitly
  included.
- **Incremental updates**: changing genre from `1980s` to `1990s`, editing a
  2-in-1 title, deleting an album's last track, or changing year must update
  mappings and counts without full rebuild; edits that do not move `mdate`
  remain subject to the existing incremental watermark caveats.
- **URL state and playback**: selected decade/year terms must round-trip
  through search/pins/URL history; `Play all` and queue ordering for a
  multi-year album need duplicate policies.

## Open questions

1. **Precedence:** if an album has both a 2-in-1 title and a decade genre,
   should the title's exact years win (recommended) or should the decade genre
   override everything? What about multiple merged raw titles with conflicting
   sources?
2. **Decade genre syntax:** confirm labels are exact `1900s`…`2090s`, or also
   allow `1980s - 1990s` ranges, `80s`, `1980's`, etc. Should every matching
   label count for multi-decade albums?
3. **2-in-1 parser strictness:** accept any `+` title with at least two
   parenthesized years (208 reference titles, recommended), or require every
   `+` segment to carry a year? Should `(year-year)` ranges or single-year
   titles be handled?
4. **Release year vs classified year:** should `albums.year` / the Released
   sort and card metadata remain the raw release tag, while timeline uses the
   derived classification, or should the classified years replace/display
   alongside it?
5. **Decade-only placement:** show decade-only albums in a dedicated lane in
   their decade band, or use the release year tag only for positioning while
   still filtering by decade?
6. **Multi-year albums in UI and counts:** should a 2-in-1 album appear in each
   year unit (with a badge), be counted in each year/decade facet, and how
   should totals and `Play all` deduplicate it?
7. **Genre facet cleanup and compatibility:** should decade labels be removed
   from the Genres facet/FTS genre terms, and what should happen to existing
   `genre:1980s` queries and saved URLs?
8. **Time facet granularity:** is the facet decade-only with year expansion,
   or a range slider/range syntax (`year:1970-1979`) as well? What are the
   Match any / Match all semantics for decades?
9. **Timeline ordering and empty years:** oldest-first vs newest-first; show
   all year units including empty ones or collapse empty years? What should
   the default view do with a decade that has only decade-only albums?
10. **Scale/lazy-loading and API:** confirm the timeline summary + lazy
    `/api/albums` per year/decade approach, or should a dedicated timeline
    endpoint return album previews and pagination? What is the expected
    initial payload budget on mobile?
11. **Incremental/schema migration:** confirm the new SQLite tables and schema
    version bump are acceptable; when should classification changes trigger a
    full rebuild vs incremental album repair?
12. **Offline cache:** when offline mode lands, should time mappings and the
    timeline be included in the cached index/API surface from day one?

## Suggested phases

1. **Classification and index groundwork:** add parser/classification helpers,
   `album_years`/`album_decades`/`decades` tables, schema bump, build and
   incremental apply, `year:`/`decade:` search terms, tests and equivalence
   checks.
2. **Time facet and API:** expose year/decade facet counts, Time sidebar
   controls, active-filter chips/URL state, and timeline summary endpoint.
3. **Timeline album view:** add the Timeline view mode, decade ribbon,
   decade bands, year units, lazy bucket loading, desktop/mobile responsive
   behavior, keyboard/accessibility, and visual regression tests.
4. **Polish/decisions:** resolve genre-facet cleanup, multi-year display and
   playback dedupe, empty/undated presentation, and any parser range extensions.

## Tests to add

- Unit parser/classification tests for decade labels, multiple decades,
  2-in-1 forms (2/3 albums, missing year, prefixes/suffixes, duplicate years,
  brackets/ranges, false positives), raw-title `//` cases, precedence, and
  merged albums.
- Full-vs-incremental index equivalence for changing year/genre/title classes
  and deleting/recreating albums; verify decade counts and year filters.
- API tests for `year:`/`decade:` filtering, facet counts, undated and
  decade-only buckets, and timeline summary responses.
- UI/e2e tests for Timeline view switch, decade ribbon navigation, year-unit
  expansion/lazy loading, multi-year badges, keyboard access, empty search
  state, mobile horizontal scrolling, and URL/filter round-trips.
