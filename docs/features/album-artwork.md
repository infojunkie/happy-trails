# Album artwork: box-set root covers, per-disc covers, and recursive PDFs

Status: **Implemented** — mockups approved; implementation complete.

## Goal

Handle box-set releases whose tracks live in disc subfolders with their own
`Folder.jpg` files (for example *Radio Nova 25 Ans // CD01 1981*,
*CD02 1982*, …), while also keeping the box-set root artwork and all PDF
booklets accessible.

Three related changes:

1. **Box-set root cover** — derive the common parent folder of all source
   paths and locate the album cover there.
2. **Per-disc covers** — show a clickable disc cover thumbnail in front of
   each disc/source heading in the album detail dialog.
3. **Recursive PDFs** — scan the album root plus child folders recursively
   and list every PDF in the dialog header, prefixing child PDFs with their
   subfolder name.

## Current behavior

- `ALBUM_QUERY` groups tracks by raw album title and gives each raw title a
  representative path via `MIN(m.path) AS cover_path`.
- For a merged album, `sqlite.ts` chooses:
  - the unsuffixed raw title's representative path if a raw title equals the
    normalized display title, otherwise
  - `sourceAlbums[0]`'s representative path, which is naturally the first
    disc (`CD01 1981`).
- Both cover endpoints use that representative track path:
  - `/api/albums/:key/cover` resolves the path to `track.id` for AudioStation;
  - `/api/albums/:key/cover/original` searches only that track's immediate
    folder for `Folder.jpg`, `cover.jpg`, etc.
- Album PDFs use the same single-folder resolution, so only the selected
  disc folder is listed.

For a box set where every disc has a ` // …` suffix, this makes the CD01
folder artwork the album cover and hides the root box-set `Folder.jpg` and
PDFs in sibling folders.

## Mockups: per-disc covers

The mockups use light-theme app styling and placeholder gradient artwork.
Desktop and mobile mockups show the proposed dialog treatment; the click
opens the existing cover lightbox for that disc's cover.

### Desktop — Show all

- Each disc/source heading gets a 42×42 px rounded thumbnail immediately to
  the left of the label (`CD01 1981`, `CD02 1982`, …).
- The thumbnail is a button with a zoom-in cursor, focus ring, hover accent
  outline/shadow, and a “View CD02 1982 cover” title/tooltip.
- Clicking the thumbnail opens the existing cover lightbox with that disc's
  cover and title `Radio Nova 25 Ans — CD02 1982`.

![Desktop album dialog with per-disc cover thumbnails](album-artwork/disc-covers-mockup-desktop.png)

### Desktop — Matching tracks

- The matching-tracks view keeps the disc heading and its thumbnail even when
  only one disc's tracks matched.

![Desktop matching-tracks view with per-disc cover](album-artwork/disc-covers-mockup-matching.png)

### Mobile

- The thumbnail compresses to 34×34 px and stays aligned with the disc label;
  labels and track rows keep the existing mobile dialog spacing.

![Mobile album dialog with per-disc cover thumbnails](album-artwork/disc-covers-mockup-mobile.png)

### Lightbox state

Clicking a disc cover opens the existing full-screen cover lightbox for that
disc, with the disc label in the lightbox title.

![Disc cover lightbox](album-artwork/disc-covers-mockup-lightbox.png)

## Proposed behavior details

### 1. Common parent folder for the root cover

- Normalize each source path to its directory.
- Take the longest common directory prefix across all source paths of the
  merged album.
  - Single-folder albums keep their existing folder.
  - `.../Radio Nova 25 Ans/CD01/...` and `.../Radio Nova 25 Ans/CD02/...`
    resolve to `.../Radio Nova 25 Ans`.
- Prefer a `Folder.jpg` / `cover.jpg` etc. in that common root for the album
  cover and `/cover/original`; fall back to the AudioStation per-track cover
  when no root file exists.
- Store the derived folder (or per-source cover references) in the index so
  lookups do not rescan paths at request time; rebuild/incremental updates
  must maintain it.

Corner case to guard: if merged raw titles live in unrelated folders whose
only common prefix is the music share root (or higher), using that folder
could pick up an unrelated cover and make PDF scans too broad. The proposed
rule is to only use the common parent when it is below the configured music
share root; otherwise fall back to the current representative-path behavior.

### 2. Per-disc covers

- Add a cover reference per raw source/disc in the tracks data (for example
  an opaque source key and cover URL rather than exposing filesystem paths).
- Show the disc thumbnail on every rendered disc/source heading in both Show
  all and Matching tracks views, including fallback `Disc N` headings.
- Click opens the existing lightbox with that disc's cover. If a disc has no
  distinct cover file, fall back to the album root cover (proposed).
- The album header keeps the root box cover.

### 3. Recursive PDF artwork

- Scan the album root folder and child folders recursively for PDFs, reusing
  the same common-parent root.
- List root PDFs as today; prefix child PDFs with their relative subfolder:
  e.g. `CD02 1982 — Booklet` or `CD02 1982 / Booklet` (separator to confirm).
- Serve child PDFs safely through a validated relative path, rejecting `..`
  and paths outside the album root.
- Cap recursion depth/entries if needed and cache the listing per album root.

## Open questions before implementation

1. **Disc click target:** confirmed — the disc cover opens the existing cover
   lightbox for that disc.
2. **Missing or duplicate per-disc cover:** confirmed — omit the thumbnail
   altogether when the disc has no distinct cover or its cover matches the
   album cover.
3. **PDF child label:** confirmed — `CD02 1982 — Booklet`, using the relative
   subfolder path for nested folders.
4. **Common-parent guard:** confirmed — skip the derived root when it is only
   the music share root and fall back to the representative track's folder.
