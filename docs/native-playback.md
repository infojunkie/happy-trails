# Native playback

Status: **Stages 1–3.5 implemented** (stream proxy, footer player, album/queue
playback, and Play all result sources). Stage 4 (polish and hardening) remains.

## Goals

- Play music inside happy-trails without redirecting to the Synology Audio
  Station web app.
- Provide a fixed footer player with play/pause, restart, seeking, track
  metadata, and a replaceable play queue with reorder/delete.
- Keep playback running while the user searches, filters, opens album dialogs,
  or otherwise interacts with the backend.
- Keep the existing Audio Station handoff as an optional, off-by-default
  fallback for unsupported formats and as an escape hatch
  (`AUDIO_STATION_LINK_ENABLED`).

## Decisions (2026-11-15)

| Topic | Decision |
| --- | --- |
| Track Play | Start that view's paged queue from the clicked track: the album in an album dialog, the playlist in playlist detail, or the matching result set in Tracks results. The page containing the clicked track is fetched when it is beyond the first page, and its payload uses the `PAGE_SIZE` queue window. Replacement always starts playing; there is no paused-preservation exception. Album Play starts the paged album queue from track 1. |
| Media/playback errors | Stop on the failed track and surface the error in the sticky header banner; never auto-advance. |
| Server unreachable | A failed session probe stops playback with a connection error in the header and does not skip tracks. |
| Deleting the playing item | Advance to the next queue item; stop if the queue becomes empty. |
| Persistence | Restore the queue/current item/position after a reload, paused. |
| Crossfade | Not implemented. Use an instant switch between two preloaded `<audio>` elements. |
| Screen wake lock | Shared automatically by the native player while playing and full-screen animated Cover Flow, gated by `SCREEN_WAKE_LOCK_ENABLED`; released on pause/end/error/hide and re-acquired when visible while any consumer still holds it. Best-effort. |
| Audio Station fallback | Retained as an optional handoff, gated by `AUDIO_STATION_LINK_ENABLED` (default `false`) and the existing frontend target. |
| Unsupported formats | WMA is ignored for native playback. No transcoding or special-case detection; the generic error state can offer the Audio Station fallback. |

## Prototype findings (verified against the NAS on 2026-11-15)

### Endpoint

```
GET /webapi/AudioStation/stream.cgi
    ?api=SYNO.AudioStation.Stream
    &version=2
    &method=stream
    &id=music_<track.id>
    &library=shared
```

`music.id` and `track.id` are separate sequences. The client uses `music.id`;
the server maps it to `track.id` with the existing
`loadPlaybackTrackIdForMusicId()` query and sends `music_<track.id>` upstream.

### Authentication

- Login with `SYNO.API.Auth` v7.
- The stream request needs the `id`/`did` cookies **and** a `SynoToken`
  (query parameter or `X-SYNO-TOKEN` header).
- `_sid` also works as an authentication fallback.
- A token without the cookies returns DSM error 105.
- The browser must never see these credentials. happy-trails proxies the
  stream and only exposes a same-origin URL.

### Range and metadata

- `Range` requests return `206` with `Content-Range` and `Accept-Ranges: bytes`.
- Open-ended (`bytes=N-`) and suffix (`bytes=-N`) ranges work.
- `HEAD` returns `Content-Type`, `Content-Length`, and `Accept-Ranges`.
- Seeking in the browser works through the proxy without custom buffering.

### Codecs

| Format | Upstream type | Browser |
| --- | --- | --- |
| FLAC | `audio/x-flac` | Plays in Chromium and Firefox; normalize to `audio/flac` for broader compatibility. |
| MP3 | `audio/mpeg` | Plays. |
| WAV | `audio/wav` | Plays. |
| WMA | `audio/x-ms-wma` | Not supported natively; use the Audio Station fallback when enabled. |

Library composition at the time of the spike: 372,408 FLAC (90.8%), 37,525 MP3
(9.1%), 311 WMA (0.08%), 1 WAV.

### Track transitions

Two `<audio>` elements with the next track preloaded on `preload="auto"`
produced an `ended` → `playing` gap of **0–1 ms** in Chromium and Firefox.
Preload starts after the current track is playing so the initial buffering is
not split between two streams.

## Architecture

```
Browser <audio>
   │ GET /api/stream/<musicId> (Range)
   ▼
happy-trails
   │ session cookie → UserSession → DsmClient
   │ musicId → track.id
   │ GET AudioStation/stream.cgi?id=music_<track.id>
   ▼
Synology Audio Station
   │ 200/206 + audio
   ▼
happy-trails pipes the response back (and aborts upstream on disconnect)
```

- Streaming requires the signed-in user's happy-trails session. The stream
  endpoint returns `401` without one, and the UI hides the play controls and
  footer while signed out. A restored queue stays in `localStorage` but is not
  shown until the user signs in.
- The queue and playback state live entirely in the browser. The backend has
  no queue to be invalidated by user interactions.
- The footer and audio elements live outside the re-rendered content, so SPA
  navigation, search, and dialogs cannot stop playback.
- The stream URL is stable and same-origin; the browser sends the `mw_session`
  cookie automatically. A DSM token expiry is repaired by `DsmClient` with an
  in-memory re-login for live sessions. If Synology rejects the token and
  renewal is impossible, the server drops the session; the client detects it
  through `/api/status` or a `401`, clears user-specific UI, allows an
  already-playing stream to finish, and the next session-requiring action or
  stream rejection reopens sign-in.
- A full page reload stops the old audio element, but the saved queue,
  current track, position, and resume intent are restored from `localStorage`.
  If playback was active (or pending recovery), the player tries to resume
  automatically once configured and signed in; a paused reload stays paused.
  A server restart interrupts the in-flight stream, but the queue, current
  track, and position are preserved and playback resumes automatically once
  the server and a valid session are available again (after sign-in when the
  restart could not restore a valid DSM token/session).

## HTTP API

### `GET|HEAD /api/stream/:musicId`

Requires a signed-in happy-trails session.

| Status | Meaning |
| --- | --- |
| `200`/`206` | Audio stream; upstream metadata is forwarded. |
| `400` | The music id is not a positive integer. |
| `401` | Not signed in. |
| `404` | No playable file for this track. |
| `416` | The requested range is beyond the end. |
| `502` | DSM could not open the stream. |

Forwarded headers: `Content-Type` (with FLAC/WAV aliases normalized),
`Content-Length`, `Content-Range`, `Accept-Ranges`, `Last-Modified`, `ETag`.
Responses use `Cache-Control: private, max-age=3600` and
`X-Accel-Buffering: no`. `Range` and `If-Range` are forwarded upstream.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AUDIO_STATION_LINK_ENABLED` | `false` | Enables Audio Station handoff links (modifier/middle-click Play, dialog/error links, and `/play` routes). Requires a resolved frontend target (`DSM_FRONTEND_URL` or `DSM_URL`). The legacy `AUDIO_STATION_FALLBACK_ENABLED` name is accepted when this variable is unset. |
| `SCREEN_WAKE_LOCK_ENABLED` | `true` | Holds a shared screen wake lock while the player is playing or full-screen animated Cover Flow is active. Best-effort: only while the page is visible, and browsers may deny or release the lock. |

In-app playback is always available when `DSM_URL` is configured; there is no
separate native-playback feature flag.

The existing `DSM_FRONTEND_URL` / `DSM_FRONTEND_ALLOWED_ORIGINS` rules still
apply to the fallback redirect.

## Stages

### Stage 1 — Server-side stream proxy (done)

- `DsmClient.openAudioStream()` with cookie/token auth, `_sid` fallback,
  Range/HEAD forwarding, MIME normalization, and one re-auth retry.
- `PlaybackService.openStream()` mapping `music.id` → `track.id`.
- `GET|HEAD /api/stream/:musicId` with session auth, status mapping, streaming,
  abort-on-disconnect, and cache/proxy headers.
- Tests: signed-out, invalid id, Range, HEAD, 416, missing track, DSM failure,
  MIME normalization.
- Verified through the real app against the NAS: `206`, 1024 bytes,
  `audio/flac`, `Content-Range: bytes 0-1023/9193`.

### Stage 2 — Player footer and single-track playback (done)

- Static footer outside the dynamic content: cover/title/artist/album,
  play/pause, restart, previous/next, seek bar, elapsed/remaining time, queue
  toggle.
- Two persistent `<audio>` elements with preload/swap; verified real FLAC
  playback through the proxy in Chromium.
- Existing play links are intercepted; signed-out clicks route through the
  login dialog first, then resume the pending action.
- Modifier-click / middle-click opens the Audio Station handoff when
  `AUDIO_STATION_LINK_ENABLED=true`.
- Login copy updated (streaming, not queueing in Audio Station).

### Stage 3 — Album playback and queue (done)

- Album Play starts the paged album queue from track 1 and reads **Play**.
  Track Play starts the same paged queue from the clicked track; replacement
  always starts playing immediately.
- Album-dialog Album Play respects the active track filter and closes the
  dialog so the footer is reachable; track Play uses the same visible/filtered
  track set and keeps the dialog open.
- Queue panel: current/next highlight, click-to-play, remove, clear, move
  up/down buttons, and drag-and-drop reordering. The playing row scrolls into
  view (centered where possible) when the track changes or the panel opens;
  the first and last rows clamp to the list edges. An open panel stays open
  when Play controls append to or reset the queue.
- Stable queue item ids so editing does not lose the playing item.
- Auto-advance with a preloaded next track; queue edits refresh the preload.
- Deleting the playing item advances; deleting the last playing item selects
  the previous item paused.
- Queue and position persist in `localStorage` with a resume flag: a paused
  reload stays paused, while active or interrupted playback attempts to resume
  after configuration/sign-in.

### Stage 3.5 — Play all search results (done)

- A **Play all** button sits beside the result summary. In Albums mode it
  queues every track of every matching album (album order, then disc/track);
  in Tracks mode it queues the matching tracks.
- `GET /api/playback/tracks?mode=albums|tracks&q=&sort=&order=&seed=&offset=&limit=` returns
  flat, track-level pages for both modes. Albums mode flattens the album query
  on the server instead of fetching each album separately.
- The player keeps a visible window equal to the page size (`PAGE_SIZE`, read
  from `/api/status`; 48 by default, the same value the Load-more button uses)
  and refills when fewer than 12 tracks remain after the current one. It fetches
  exactly enough to restore the window, trims items before the current track
  only after a page commits, and persists the source cursor with the queue.
- The source remembers the original `q`, `sort`, `order`, `seed`, and `mode`; changing the
  visible search does not change refills. Pressing Play all again starts a new
  search source; track/album/playlist playback starts a new source for that
  album, playlist, or result set; clearing the queue or signing out clears it.
- A playlist's **Play** action uses the same cursor and window. Its descriptor
  carries a `playlistId`; refills read `/api/playlists/:id/tracks` instead of
  the search endpoint. Playlist rows whose path is not in the index cannot
  stream natively, so the cursor tracks source rows consumed separately from
  the queued track count.
- Track Play in Tracks results, playlist detail, and the album dialog builds
  the same paged source with the page containing the clicked track as the
  first page (`floor(index / PAGE_SIZE) * PAGE_SIZE`) and starts at the
  clicked track's position within it. Album queues use an `albumKey` source
  descriptor and slice the album's track list (filtered to matching tracks
  when the dialog filter is active). Playlist page offsets count raw source
  rows, including unindexed rows, while the start index counts playable rows.
  A queue source created from a non-zero page offset advances `nextOffset`
  from that offset.
- Refill failures leave the queue and cursor intact and retry on a later
  trigger. Library version changes are handled best-effort.

### Stage 4 — Robustness and polish (partially done)

Already included:

- Queue/current item/position persistence in `localStorage` with a resume
  intent flag: paused reloads stay paused, active/interrupted playback resumes
  after configuration/sign-in.
- Unsupported-format error state with the Audio Station fallback. Playback
  errors stop on the failing track (no automatic skip) and appear in the sticky
  header banner; an unreachable server is reported as a connection error.
  Tracks that the browser cannot decode are marked with a warning icon
  (`playable: false`) in track lists and the queue; the internal file format is
  not exposed to the client.
- Volume slider and mute button, persisted separately from the queue.
- Player keyboard shortcuts (play/pause, seek, previous/next, volume, mute,
  restart) and a complete shortcut reference in the `?` help dialog.
- Focused accessibility pass: live track announcements, labels and
  `aria-keyshortcuts`, accessible queue controls, warning badge semantics.
- Media Session metadata, artwork, media-key handlers, and
  `setPositionState()` timeline sync for lock screens, notifications, and
  hardware/car media controls.
- A screen wake lock while playing, gated by `SCREEN_WAKE_LOCK_ENABLED`. It is
  acquired when playback starts (including buffering), released on
  pause/end/error/clear/sign-out, and re-acquired when the page becomes visible
  again. Full-screen Cover Flow holds the same shared, reference-counted lock
  while active, so leaving one consumer never releases it while the other still
  needs it. The browser may deny or release it (power saving, insecure context),
  and it cannot survive the user locking the phone or switching apps. It is a
  workaround for browsers refusing to start the next track while the page is
  hidden, not a substitute for a compliant foreground service.
- Session loss handling. Sessions have no local idle TTL; Synology decides
  token validity, and the server drops a session only after DSM rejects the
  token and renewal fails (or the user signs out). `/api/status` reports
  `authenticated`/`account`, and the client clears personal playlists, pins,
  and the session button immediately when the session disappears. If a stream
  is already playing, its current track is left alone; new session-requiring
  actions show the sign-in dialog. A rejected stream is distinguished from a
  codec error by probing `/api/session`. Queue and position are preserved. An
  interrupted current track resumes two seconds before the saved position
  after sign-in; a track that failed before starting begins at 0. A server
  restart also kills the in-flight stream. If the session probe reports a
  rejected session, playback stops and the sign-in dialog opens; if the probe
  cannot reach the server, playback stops with a connection error in the
  header and does not advance. The interrupted playback stays pending, and
  resumes automatically once a status poll finds the server reachable again or
  the user signs back in; pressing Play earlier retries immediately from the
  saved position.
- Full-size cover lightbox from the album dialog cover and player-footer cover.
  It uses a native modal dialog with an X button, Escape, and backdrop-click
  dismissal; other cover clicks keep their existing album-opening behavior.
  The image comes from the album folder's original `Folder.jpg` (or similar)
  through FileStation, falling back to the 480px AudioStation cover.
- Responsive footer and queue panel; drag plus accessible move buttons.
- README, `.env.example`, and this design document.

Remaining:

- Real Safari/iOS verification: the Playwright WebKit project now covers
  desktop WebKit, but it is not Apple Safari. Check autoplay after the async
  album fetch, two-element preload, and the iOS volume-slider behavior on real
  devices; harden only if those checks fail.
- Release notes and version bump.

## Corner cases

- Removing/reordering items before, at, or after the playing item.
- Starting mid-list from a page containing the clicked track keeps that page's
  earlier tracks as history; the existing refill trims them once the window
  advances. A track beyond the first page starts from its page rather than
  materializing earlier pages.
- A preload racing a queue replacement or deletion (use a generation token).
- Track removed or renamed in the library (stream 404 → stop on that track
  with the error in the header).
- Album with no playable tracks.
- Session expiry or server restart while a track is playing: keep the current
  stream if the server is still up, otherwise preserve the position and resume
  two seconds earlier after sign-in. A track that failed before starting
  resumes from 0. A server restart interrupts playback until the server and
  session return; explicit sign-out still stops and clears playback.
- The screen wake lock is released when the page is hidden or the browser/system
  denies it; the underlying browser/Android background-media limitation remains,
  and a manually locked phone still stops the transition.
- Safari/iOS autoplay: unlock both audio elements on the first user gesture.
- Library index rebuilds block the Node event loop and can briefly stall audio;
  move the build to a worker if this becomes noticeable.
- Reverse proxies must not buffer the audio response.
- Never forward DSM credentials or cookies to the browser.
