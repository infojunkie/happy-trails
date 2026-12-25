# Header redesign

Status: **Proposed** — planning only; no implementation yet.

## Goal

Redesign the top-level header so the app branding, search, mode switch, sort,
filters, and results controls stay available while browsing on all screen
sizes, with less clutter and less wasted vertical space than the current
layout.

The redesign keeps the existing interactions (search dialog, Help, Refresh,
sort menu, session/sign-in, active-filter chips, share, album view switch,
error banner) and changes where they live:

- **Desktop:** move the results header (summary, Play all, active filters,
  share, view switch) into the fixed top header; remove library stats from the
  header; remove the outer capsule around the search-mode pills; right-align
  the results summary.
- **Tablet:** define the previously unspecified 621–980px layout, following
  the same collapsible-header model as mobile.
- **Mobile:** make the whole header collapsible, leaving only a compact top row
  with branding, the Help / Search / Refresh icons, and the collapse/expand
  toggle; move the filters and results header into the expandable area.

## How the header works today

- `public/index.html` has a single sticky `<header class="site-header">`
  containing:
  - `.brand` — logo mark, **Happy Trails** title, and the library stats line
    (`#library-stats`, for example `26,130 albums · 408,450 tracks`).
  - `.header-controls` — `search-mode` pills (Albums / Tracks / Artists /
    Playlists / Pins), desktop search field (`#search-trigger`) or narrow-screen
    search icon (`#search-trigger-button`), Help button (`?`), sort menu,
    Refresh button, and session button.
  - `#error-banner` — full-width sticky alert.
- `.results-header` lives inside `<main class="content">`, above the album
  grid. It contains the results summary and **Play all** on the left, and the
  active-filter chips, Share button, and album view switch on the right.
- `.facets` is a left sidebar above 980px. At ≤980px `.layout` becomes a
  single column and the facets card is stacked above the results.
- Breakpoints in `public/styles.css`:
  - **Desktop** (>980px): search field visible, 272px sidebar plus content.
  - **Tablet** (621–980px): search field hidden in favour of the search icon,
    header wraps, single-column layout, filter card stacked above results;
    the desktop-style player is used at 621–900px and the single-row desktop
    player above 900px.
  - **Mobile** (≤620px): phone layout with the compact mobile player footer.
- Client layout details that depend on the header:
  - `syncHeaderHeight()` in `src/client/main.ts` writes `--header-height` from
    the header's rendered height (the sticky `.facets` sidebar offsets itself
    with it) and calls `player.syncViewport()`.
  - `positionSearchDialog()` overlays the desktop search dialog from the
    brand's right edge to the search field's right edge, falling back to the
    full-width sheet below 980px or when the controls wrap.
  - The `search-mode` container is a rounded capsule with the pills centered
    when they wrap onto a second row.
  - The brand stats line is repeated information with the results summary
    (`Showing 60 of 26,130 albums`).

## Requirements from the earlier discussion

These requirements were agreed in the 2026-12-24 design discussion:

1. **R1 — Desktop results header in the sticky header.** Move
   `.results-header` into the fixed top header.
2. **R2 — Mobile collapsible header.** Move the filters, followed by the
   results header, into the fixed top header, and make the whole header
   collapsible, leaving only the top row of app branding and a collapse/expand
   button.
3. **R3 — Mode pills.** Remove the outer rounded `search-mode` container
   (pills sit as bare controls); when the `search-mode` pills span multiple
   rows they are right-aligned instead of centered.
4. **R4 — Top toolbar order.** Help, Search, then Refresh are the leftmost
   parts of the top toolbar, in that order.
5. **R5 — Mobile icon placement.** On mobile, Help, Search, and Refresh stay
   to the left of the new collapse/expand icon in the top header row.
6. **R6 — Remove stats.** Remove the library stats from the top header.
7. **R7 — Collapsed default.** On mobile, always start collapsed.
8. **R8 — Collapsible top row.** Keep Sort and the username as the top row of
   the collapsible area.
9. **R9 — Long usernames.** At 320px with a long account name, cap the
   username at 42% width and ellipsize both the sort control and the username
   so they cannot overlap (validated in the earlier 320px renderings).
10. **R10 — Desktop summary on the right.** Bring `Showing 60 of 26,130
    albums` (with Play all) to the right side of the header results row,
    aligned with the results tools / view switch.
11. **R11 — Check widths first.** Produce renderings at multiple widths to
    validate the mobile layout before implementing.
12. **R12 — Preserve behavior.** Keep the existing search dialog, Help, stale
    Refresh state, sort menu, session, active filters, share, view switch,
    error banner, dark theme, 16px touch inputs, and keyboard/accessibility
    behavior.

## Previous attempt and revert

An implementation of the requirements above was applied on 2026-12-24 and
reverted on 2026-12-25 because it "did not respond as well as expected in
daily use, especially the adjusted desktop mode."

What the reverted attempt did, for reference:

- Desktop header row order: brand → Help → Search field → Refresh → mode pills
  → Sort → session. The results header was moved into the header as a second,
  right-aligned row (`justify-content: flex-end`) inside the sticky header.
- Mobile (≤620px): only the brand top row, Help / Search / Refresh, and the
  chevron toggle were visible when collapsed; expanding revealed Sort +
  username, bare right-aligned mode pills, the filters card, and the results
  header. Filters were moved between the sidebar and the mobile header via
  `matchMedia`; long usernames were capped at 42%; the expanded panel scrolled
  internally.
- Library stats were removed from the header and from the status handler.
- `tests/ui/header-layout.spec.ts` was added and the existing map/player tests
  updated for the collapsed mobile header; all 138 Chromium UI tests passed.

The requirements remain the baseline, but the desktop result needs to be
revisited before implementing again (see Open questions). The mockups in this
study show the requirements baseline; they are not a final decision on the
desktop variant.

## Proposed redesign by breakpoint

Breakpoint ownership follows the existing CSS breakpoints:

| Layout | Width | Header model | Filters | Results header |
| --- | --- | --- | --- | --- |
| Desktop | >980px | Sticky two-row header: top toolbar + results row | Left sidebar (sticky) | Right-aligned row inside the top header |
| Tablet | 621–980px | Sticky collapsible header, same model as mobile; starts collapsed (recommended) | Inside expanded header | Inside expanded header |
| Mobile | ≤620px | Sticky collapsible header; top row always visible; starts collapsed | Inside expanded header | Inside expanded header |

### Desktop (>980px)

- **Top toolbar row:** brand (logo + **Happy Trails**, no stats) → Help (`?`)
  → search field → Refresh → mode pills → Sort → user/session.
  - Help, search, and Refresh are the leftmost controls after the brand
    (R4); the mode pills, sort control, and session button sit on the right.
  - The search field stays the editable applied-query field (desktop only);
    the `/` hint and kbd shortcut remain. The search dialog overlay geometry
    must be re-checked because it currently spans from the brand to the search
    field.
  - The search-mode pills lose their outer capsule (R3). The active pill
    keeps a surface background and subtle shadow; inactive pills are muted
    text. If the pills wrap to a second row, the row is right-aligned.
  - Sort keeps its label and menu; Refresh keeps its stale/updating states;
    the session button keeps its signed-in/signed-out states.
- **Results row inside the sticky header:** right-aligned cluster containing
  `Showing N of M albums`, **Play all**, active-filter chips, Share, and the
  Grid / Cover Flow / World map switch (R1, R10). The left side of this row is
  empty in the mockup; it could instead hold the active-filter chips (open
  question).
  - Because the results row is inside the sticky header, the header is taller
    (~two rows); `--header-height` keeps the sticky sidebar and player offsets
    in sync.
- **Sidebar:** unchanged; facets remain in the left sidebar above 980px.
- **Content:** album grid starts directly below the header; no in-content
  results row.

### Tablet (621–980px)

Tablet behavior was not part of the earlier discussion; this is the proposed
default:

- **Top row:** brand + Help, Search icon, Refresh icon, and the collapse/expand
  toggle. Search is an icon because the search field is already hidden at
  ≤980px; the search dialog opens full-width.
- **Collapsible area (expanded state):**
  1. Sort + username row (sort button fills the available width; username on
     the right).
  2. Mode pills, bare controls, right-aligned when wrapping (with the extra
     width they fit on one row at 621px and above).
  3. Filters card (Genres, Regions, Series, …) expanded facet sections start
     collapsed, as today.
  4. Results header: summary + Play all on the left; active-filter chip(s),
     Share, and the view switch on the right.
- **Default state:** starts collapsed, consistent with mobile; the expanded
  state is shown in the tablet mockup. (Open question: tablets may have enough
  room to start expanded.)
- **Content:** single-column layout below the header; 3 album columns at
  820px wide. The existing player rules (desktop-style at 621–900px) are
  unchanged.

### Mobile (≤620px)

- **Collapsed (always the starting state, R7):** one top row with the brand
  mark and title on the left, then Help (`?`), Search, Refresh, and the
  collapse/expand chevron toggle to their left (R5) on the right. No stats
  (R6), no sort, no mode pills, no filters, no results header.
  - The search icon keeps its active-query indicator dot (`has-query`).
  - The toggle exposes `aria-expanded`, `aria-controls`, and an
    Expand / Collapse label/title; the chevron points down when collapsed and
    up when expanded.
- **Expanded (after tapping the toggle), in order (R2, R8):**
  1. **Sort + username row** — sort button takes the remaining width, username
     button on the right, capped at 42% width; both ellipsize at 320px (R9).
  2. **Mode pills** — bare controls (no capsule), right-aligned when wrapping;
     at 390px they fit on one row; at 320px they wrap right-aligned.
  3. **Filters card** — the existing `.facets` card (Genres, Regions, Series,
     Not on the map when applicable), sections collapsed by default.
  4. **Results header** — summary + Play all on the first row; active filter
     chip(s), Share, and view switch wrap to a right-aligned second row when
     needed.
- The expanded area scrolls inside the header (`max-height` constrained to the
  viewport minus the top row, `overflow-y: auto`, `overscroll-behavior:
  contain`) so it never pushes content off-screen or traps the page.
- Collapse state is not persisted: every reload or navigation to the app
  starts collapsed. Resizing across the breakpoint re-syncs the layout.
- The fixed mobile player footer stays at the bottom; album cards scroll
  beneath the sticky header and above the footer.

## Mockups

Desktop (1440×900): two-row sticky header with the results row right-aligned,
bare mode pills, no stats, and sidebar facets:

![Desktop header redesign mockup](header-redesign/header-mockup-desktop.png)

Tablet (820×1180, expanded state; default is collapsed):

![Tablet header redesign mockup](header-redesign/header-mockup-tablet.png)

Mobile (390×844, collapsed default and expanded states side by side):

![Mobile header redesign mockup](header-redesign/header-mockup-mobile.png)

Mockup notes:

- Counts, album titles, genres, and session names are illustrative
  placeholders, not a snapshot of the library.
- The mockups use the light theme; dark mode inherits the existing colour
  tokens.
- The mobile expanded frame shows the filters card collapsed (as it starts in
  the app). The 320px long-username state uses the 42% cap + ellipsis rule
  from R9.
- The tablet frame intentionally shows the expanded state so the ordering of
  sort, mode pills, filters, and results header is visible; collapsed shows
  only the top row.

## Interaction and accessibility details

- **DOM and focus order.** Build the header in logical tab order (brand →
  Help → Search → Refresh → toggle on narrow screens; mode pills → sort →
  session; results summary → Play all → active filters → share → view
  switch). Avoid using CSS `order` to create a keyboard order that differs
  from the visual order. On mobile, the collapsed controls must be hidden from
  the tab order and accessibility tree (`hidden`/`display: none`), not just
  visually clipped.
- **Header height synchronization.** Keep `syncHeaderHeight()` (ResizeObserver
  + resize) driving `--header-height` and `player.syncViewport()`; expanding
  and collapsing the header changes the height and must update sidebar
  offsets, scroll targets, and the player viewport.
- **Filters relocation.** The previous attempt moved the `.facets` element
  between the sidebar and the expanded header via `matchMedia`. Preserve
  facet expansion state, scroll positions, and focus when moving; ensure
  `aria-controls`/labels still point at valid elements. A CSS-only alternative
  (for example rendering the same markup in a grid area/`display: contents`)
  may avoid DOM moves but must not duplicate form controls.
- **Sort panel.** The sort menu is absolutely positioned under its button. In
  the scrollable mobile expanded panel, `overflow-y: auto` can clip it; verify
  the panel is fully visible or render it with fixed/popover positioning.
- **Search dialog.** The desktop dialog overlays from the brand's right edge
  to the search field's right edge; reordering Help/Search/Refresh changes
  those boxes. Keep the full-width sheet fallback at ≤980px and whenever the
  top toolbar wraps.
- **Error banner.** `#error-banner` stays inside the sticky header as a
  full-width row below the toolbar, visible while scrolling; on mobile it must
  not be hidden inside the collapsed area.
- **Touch and iOS.** Keep search inputs at 16px to avoid iOS focus zoom; keep
  tap targets at least ~30–32px. Consider safe-area inset padding on notched
  phones.
- **Motion.** Chevron rotation and any expand/collapse animation should
  respect `prefers-reduced-motion`.
- **Small screens.** At 320px with a long username, sort and username stay on
  one row without overlap (R9). In landscape or with many active filter chips,
  the expanded header can consume most of the viewport; internal scrolling and
  a height cap keep the page usable.

## Edge cases

- **Signed in vs signed out:** five mode pills when signed in (including
  Pins) vs four when signed out; the session button shows Sign in or the
  username.
- **Narrow desktop widths (981–1200px):** the top toolbar has the least room
  while the sidebar is still present; mode pills may wrap (must be
  right-aligned), the search field shrinks, and the results row may wrap to
  more lines. Confirm the sticky header does not become too tall.
- **Long account names:** cap at 42% on narrow screens, ellipsize the username
  and the sort label; provide the full name via title/tooltip and accessible
  name. Avoid squeezing the sort control into unreadable text.
- **Long search queries / applied query:** the desktop search field
  ellipsizes; the mobile/tablet icon carries the active-query dot. Decide
  whether the collapsed header also signals active filters.
- **Many active filters:** chips wrap inside the results row and can grow the
  sticky header. Consider limiting/collapsing chips or using the empty left
  side of the desktop results row.
- **Tablet orientation and breakpoint boundaries:** resizing across 620/621px
  and 980/981px must move the facets between header and sidebar, switch the
  search field/icon, and restore the right header model without losing state.
- **Mobile landscape / short viewports:** the expanded header may approach
  the full viewport height; cap the expanded area and keep it scrollable.
- **Sticky header and anchors:** `--header-height` must stay accurate when
  rows wrap, the error banner appears, or facets expand inside the header;
  scroll-to-top and `#album-results` focus jumps should clear the header.
- **Stats removal:** existing tests and status UI may reference
  `#library-stats`; the library totals remain available through the results
  summary (`Showing N of M albums`) and `/api/status`. Decide where totals
  live when the results summary is hidden (collapsed mobile header).
- **Future offline indicator:** `docs/features/offline-mode.md` plans a header
  offline icon; reserve a slot in the top toolbar so it does not force another
  rearrangement.
- **Search dialog positioning:** the desktop overlay geometry depends on the
  brand, search field, and whether the toolbar wrapped; retest after moving
  controls.

## Feasibility and implementation impact

**Overall: feasible and client-only** — no server, API, index, or playback
changes are needed.

- Files: [`public/index.html`](../../public/index.html),
  [`public/styles.css`](../../public/styles.css),
  [`src/client/main.ts`](../../src/client/main.ts), plus
  [`docs/ui.md`](../ui.md) and UI tests.
- Reuse the existing DOM/CSS components and tokens; the earlier attempt
  already demonstrated the mechanics (media-query filter relocation, collapse
  state, header-height sync, long-username cap, header-layout tests).
- Main risks are layout/usability rather than technical:
  - desktop sticky-header height and the right-aligned results row;
  - filters moving between sidebar and header without losing state or focus;
  - sort menu clipping in the scrollable expanded panel;
  - search dialog overlay geometry after reordering controls;
  - tablet behavior, which was not covered by the earlier attempt.

## Open questions

1. **Desktop layout after the revert:** keep the two-row sticky header with
   the right-aligned results row (the requirements baseline shown in the
   mockup), or revisit the desktop arrangement (for example a single dense row
   on wide screens, a left-aligned results summary with right-aligned tools,
   or a compact-on-scroll header)? What specifically felt wrong in desktop
   daily use?
2. **Tablet model:** confirm the 621–980px breakpoint and whether tablet uses
   the collapsible header (recommended) or keeps a desktop-style header with
   the results row while filters stay in the stacked content card.
3. **Tablet default state:** should tablet also always start collapsed, or
   start expanded because of its width?
4. **Facets inside the expanded header:** single-column facet card on tablet
   (as on mobile), or a two-column grid of facet sections using the extra
   width? Should expanded facet lists scroll inside the header?
5. **Collapsed-state indicators:** should active filters show a dot or count
   on the toggle or search icon while the header is collapsed?
6. **Library stats:** remove from the header only (relying on the results
   summary), move them to the Help/About dialog, or drop them?
7. **Bare mode pills:** keep the active pill's surface + shadow styling (as
   mocked) or switch to underline tabs?
8. **Active-filter chips on desktop:** keep them in the right-aligned results
   cluster (as mocked) or place them in the otherwise empty left half of the
   results row?
9. **Sort menu positioning:** keep it anchored under the sort button, or use
   fixed/popover positioning to avoid clipping in the scrollable mobile
   expanded panel?
10. **Search dialog overlay:** keep the brand-to-search-field desktop overlay,
    or widen/reposition it now that Help and Refresh sit before the search
    field?
11. **Long-username cap:** confirm 42% applies to all ≤980px layouts, and
    whether the sort label should be shortened on narrow screens.
12. **Collapsed-state persistence:** confirm mobile always starts collapsed;
    should tablet/desktop remember state, and should resizing/orientation
    reset it?
13. **Maximum sticky height:** is a two-row desktop sticky header acceptable,
    or should part of it compact/collapse on scroll?
14. **Expanded header interaction on phones:** enough with an internally
    scrollable panel, or should expanding add a backdrop / close on outside
    tap, and should expanding scroll content to the top?
15. **Offline indicator:** where in the top toolbar should the planned offline
    icon go, so this redesign leaves room for it?

## Suggested phases

1. **Decide the open questions:** resolve the desktop direction (the reason
   for the revert), tablet model/default, and collapsed-state indicators.
2. **Validate mockups at real widths:** render desktop, tablet, and mobile
   variants at 320, 390, 741/768, 820, 1024, 1280, and 1440px plus dark mode
   and long-username states before coding.
3. **Desktop header:** implement the top toolbar order, bare right-aligned mode
   pills, stats removal, and the results row in the sticky header; verify daily
   use before proceeding.
4. **Tablet and mobile:** implement the collapsible header, toggle state and
   accessibility, filters relocation, long-username/sort ellipsis, expanded
   panel scrolling, and player/scroll synchronization.
5. **Polish and documentation:** sort-panel clipping, search-dialog geometry,
   keyboard/focus order, reduced motion, update `docs/ui.md`, and add tests.

## Tests to add

- **Desktop UI tests:** results header lives inside the sticky header; header
  order is brand → Help → Search → Refresh → mode pills → Sort → session;
  stats are absent; mode pills have no outer capsule and are right-aligned
  when wrapped; results summary/Play all sit to the right beside the tools;
  error banner remains visible while scrolling; sort/search/session/refresh
  controls still work.
- **Tablet UI tests:** at 820px and 950px the search field is an icon, the
  header is collapsible and starts collapsed, expanding shows Sort + username,
  mode pills, filters, and the results header in order; filters return to the
  sidebar above 980px; player and map controls still work.
- **Mobile UI tests:** header starts collapsed; top row order is brand → Help
  → Search → Refresh → toggle; toggle updates `aria-expanded`/label; expanded
  order is Sort + username, mode pills, filters, results header; filters move
  back to the sidebar above 620px with state preserved; 320px long username
  does not overflow or overlap; 16px input font sizes; sort panel is not
  clipped; expanded panel scrolls internally; header height CSS variable and
  player viewport sync; `prefers-reduced-motion` respected.
- **Visual regression:** desktop (1440×900), tablet (820×1180), mobile
  (390×844 and 320×700) in light and dark themes for collapsed/expanded
  states.
- **Existing tests to update:** header/error-banner tests, map and player
  tests that assume in-content results controls or an always-visible mobile
  header.
