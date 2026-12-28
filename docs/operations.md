# Operations

## Runtime notes

- The app only issues `SELECT` queries against PostgreSQL. Its local writes are
  the SQLite search index, the optional JSONL index build log, and the
  token-only session file; the search index is safe to delete and rebuilds
  from PostgreSQL.
- Index sizing, worker rebuilds, persisted-index reuse, change checks, and
  `/api/status` readiness behavior are documented in
  [SQLite search index](sqlite-index.md#storage),
  [Build and publication](sqlite-index.md#build-and-publication), and
  [Change detection and refresh](sqlite-index.md#change-detection-and-refresh).
  Open pages poll `/api/status` and reuse the old snapshot until the user
  clicks the enabled Refresh control; a rebuild failure leaves the old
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
- Authentication, token-only session persistence, and Synology-driven session
  lifetime are described in
  [Architecture](architecture.md#sign-in-sessions-and-playback-handoff).
  Two-factor-authenticated DSM accounts are not supported. The sign-in form
  sends credentials to this Node server; it binds to `127.0.0.1` by default,
  so put it behind HTTPS if exposing it on a LAN and never send DSM passwords
  over plain HTTP.
- Native playback depends on the browser's codecs. The library is almost
  entirely FLAC and MP3, which play in current Chromium and Firefox. WMA files
  (about 0.08% of the library) are not playable natively; use the Audio Station
  fallback for them. No server-side transcoding is performed. See
  [Native playback](native-playback.md) for the full playback architecture and
  [Architecture](architecture.md#sign-in-sessions-and-playback-handoff) for the
  Audio Station `/play` handoff.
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
