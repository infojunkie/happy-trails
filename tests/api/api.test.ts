import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createApp } from '../../src/server/app.js';
import { DsmError } from '../../src/server/dsm.js';
import { SCHEMA_VERSION } from '../../src/server/indexMeta.js';
import type { AlbumRow, TrackRow } from '../../src/server/db.js';
import type {
  AboutResponse,
  AlbumSummary,
  AlbumsResponse,
  ArtistsResponse,
  GenresResponse,
  PinsResponse,
  PlaylistTracksResponse,
  PlaylistsResponse,
  StatusResponse,
  TrackSearchResponse,
  TracksResponse,
} from '../../src/shared/types.js';
import { encodePlaylistKey } from '../../src/shared/urlKeys.js';
import {
  createFixtureContext,
  type FixtureContext,
  type FixtureOptions,
} from '../fixtures/library.js';
import { cookieFrom, json, startServer, type TestServer } from '../helpers/server.js';

interface RunningFixture {
  context: FixtureContext;
  server: TestServer;
}

async function runFixture(options: FixtureOptions = {}): Promise<RunningFixture> {
  const context = await createFixtureContext(options);
  const server = await startServer(createApp(context.dependencies));
  return { context, server };
}

async function closeFixture(fixture: RunningFixture): Promise<void> {
  await fixture.server.close();
  fixture.context.close();
}

async function findAlbum(
  baseUrl: string,
  title: string,
): Promise<AlbumSummary> {
  const { body } = await json<AlbumsResponse>(
    baseUrl,
    `/api/albums?q=${encodeURIComponent(`album:"${title}"`)}&limit=50`,
  );
  const album = body.albums.find((entry) => entry.album === title);
  assert.ok(album, `album ${title} was not found`);
  return album;
}

function albumKeys(albums: AlbumSummary[]): string[] {
  return albums.map((album) => album.key).sort();
}

function union(left: string[], right: string[]): string[] {
  return [...new Set([...left, ...right])].sort();
}

function intersection(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((value) => rightSet.has(value)).sort();
}

async function albums(
  baseUrl: string,
  path: string,
): Promise<AlbumsResponse> {
  const { response, body } = await json<AlbumsResponse>(baseUrl, path);
  assert.equal(response.status, 200);
  return body;
}

async function trackSearch(
  baseUrl: string,
  path: string,
): Promise<TrackSearchResponse> {
  const { response, body } = await json<TrackSearchResponse>(baseUrl, path);
  assert.equal(response.status, 200);
  return body;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

let main: RunningFixture;
let covers: RunningFixture;
let artwork: RunningFixture;

before(async () => {
  main = await runFixture({ audioStationLinkEnabled: true });
  covers = await runFixture({
    coverImages: new Map([
      [
        'covers/abbey.jpg',
        { body: Buffer.from('fixture-image'), contentType: 'image/jpeg' },
      ],
    ]),
  });
  artwork = await runFixture({
    artworkFiles: new Map([
      [
        'covers/abbey.jpg',
        new Map([
          ['Artwork.pdf', Buffer.from('%PDF-1.4 fixture artwork')],
          ['Booklet.pdf', Buffer.from('%PDF-1.4 fixture booklet')],
        ]),
      ],
    ]),
  });
});

after(async () => {
  await closeFixture(main);
  await closeFixture(covers);
  await closeFixture(artwork);
});

test('GET /api/status exposes library and playback state', async () => {
  const response = await fetch(`${main.server.baseUrl}/api/status`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const body = (await response.json()) as StatusResponse;
  assert.equal(body.ready, true);
  assert.equal(typeof body.albumCount, 'number');
  assert.ok(body.albumCount > 0);
  assert.equal(typeof body.trackCount, 'number');
  assert.ok(body.trackCount >= body.albumCount);
  assert.ok(body.libraryVersion >= 1);
  assert.equal(typeof body.lastRefreshed, 'string');
  assert.equal(typeof body.lastCheckedAt, 'string');
  assert.ok(Array.isArray(body.lastChangeReasons));
  assert.ok(Array.isArray(body.allowlistWarnings));
  assert.equal(body.refreshing, false);
  assert.ok(body.checkIntervalMs > 0);
  assert.equal(body.pageSize, 48);
  assert.equal(body.coverflowIntervalMs, 6_000);
  assert.equal(body.searchHistoryLimit, 50);
  assert.equal(body.error, null);
  assert.equal(body.playbackEnabled, true);
  assert.equal(body.audioStationLinkEnabled, true);
  assert.equal(body.screenWakeLockEnabled, true);
  assert.equal(body.authenticated, false);
  assert.equal(body.account, null);
});

test('GET /api/about exposes package metadata', async () => {
  const response = await fetch(`${main.server.baseUrl}/api/about`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as AboutResponse;
  assert.equal(body.name, 'happy-trails');
  assert.match(body.version, /^\d+\.\d+\.\d+/);
  assert.equal(body.schemaVersion, SCHEMA_VERSION);
  assert.notStrictEqual(body.description, undefined);
  assert.equal(body.author?.name, 'Karim Ratib');
  assert.notStrictEqual(body.author?.url, undefined);
  assert.notStrictEqual(body.issuesUrl, undefined);
  assert.notStrictEqual(body.homepageUrl, undefined);
});

test('homepage meta description comes from package.json', async () => {
  const aboutResponse = await fetch(`${main.server.baseUrl}/api/about`);
  assert.equal(aboutResponse.status, 200);
  const aboutBody = (await aboutResponse.json()) as AboutResponse;
  assert.ok(aboutBody.description);
  const escaped = aboutBody.description
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  for (const path of ['/', '/index.html']) {
    const response = await fetch(`${main.server.baseUrl}${path}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(
      html.includes(`<meta name="description" content="${escaped}" />`),
      `${path} should use the package description`,
    );
  }
});

test('GET /api/session starts signed out', async () => {
  const { response, body } = await json<{
    authenticated: boolean;
    account: string | null;
  }>(main.server.baseUrl, '/api/session');
  assert.equal(response.status, 200);
  assert.deepEqual(body, { authenticated: false, account: null });
});

test('session login validates input and creates a cookie session', async () => {
  const missing = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice' }),
    },
  );
  assert.equal(missing.response.status, 400);

  const login = await json<{ authenticated: boolean; account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  assert.equal(login.response.status, 200);
  assert.deepEqual(login.body, { authenticated: true, account: 'alice' });
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);
  assert.match(cookie, /^mw_session=/);

  const session = await json<{ authenticated: boolean; account: string }>(
    main.server.baseUrl,
    '/api/session',
    { headers: { Cookie: cookie } },
  );
  assert.deepEqual(session.body, { authenticated: true, account: 'alice' });

  const logout = await json<{ authenticated: boolean; account: string | null }>(
    main.server.baseUrl,
    '/api/session/logout',
    { method: 'POST', headers: { Cookie: cookie } },
  );
  assert.deepEqual(logout.body, { authenticated: false, account: null });
  const afterLogout = await json<{ authenticated: boolean }>(
    main.server.baseUrl,
    '/api/session',
    { headers: { Cookie: cookie } },
  );
  assert.equal(afterLogout.body.authenticated, false);
});

test('status polling and API activity do not reissue the persistent cookie', async () => {
  const login = await json<{ authenticated: boolean; account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);
  assert.match(
    login.response.headers.get('set-cookie') ?? '',
    /Max-Age=34560000/,
  );

  const status = await json<StatusResponse>(
    main.server.baseUrl,
    '/api/status',
    { headers: { Cookie: cookie } },
  );
  assert.equal(status.body.authenticated, true);
  assert.equal(status.body.account, 'alice');
  assert.equal(status.response.headers.get('set-cookie'), null);

  const activity = await fetch(`${main.server.baseUrl}/api/genres`, {
    headers: { Cookie: cookie },
  });
  assert.equal(activity.status, 200);
  assert.equal(activity.headers.get('set-cookie'), null);

  await fetch(`${main.server.baseUrl}/api/session/logout`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
});

test('a rejected DSM session is dropped on playlist access', async () => {
  const fixture = await runFixture();
  try {
    const login = await json<{ account: string }>(
      fixture.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'secret' }),
      },
    );
    const cookie = cookieFrom(login.response);
    assert.ok(cookie);

    fixture.context.dependencies.playlists.list = async () => {
      throw new DsmError('DSM session rejected', 105);
    };
    const response = await fetch(`${fixture.server.baseUrl}/api/playlists`, {
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 401);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /session expired/i);
    assert.match(response.headers.get('set-cookie') ?? '', /mw_session=;/);

    const probe = await json<{ authenticated: boolean }>(
      fixture.server.baseUrl,
      '/api/session',
      { headers: { Cookie: cookie } },
    );
    assert.equal(probe.body.authenticated, false);
  } finally {
    await closeFixture(fixture);
  }
});

test('a rejected DSM session redirects play handoff to sign-in', async () => {
  const fixture = await runFixture({
    audioStationLinkEnabled: true,
    playbackError: new DsmError('DSM credentials are unavailable', undefined, true),
  });
  try {
    const login = await json<{ account: string }>(
      fixture.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'secret' }),
      },
    );
    const cookie = cookieFrom(login.response);
    assert.ok(cookie);

    const response = await fetch(`${fixture.server.baseUrl}/play/track/1`, {
      redirect: 'manual',
      headers: { Cookie: cookie },
    });
    assert.equal(response.status, 303);
    assert.equal(
      response.headers.get('location'),
      '/?login=1&playTrack=1',
    );
    assert.match(response.headers.get('set-cookie') ?? '', /mw_session=;/);

    const probe = await json<{ authenticated: boolean }>(
      fixture.server.baseUrl,
      '/api/session',
      { headers: { Cookie: cookie } },
    );
    assert.equal(probe.body.authenticated, false);
  } finally {
    await closeFixture(fixture);
  }
});

test('session login reports DSM credential errors', async () => {
  const fixture = await runFixture({
    loginError: new DsmError('bad credentials', 400),
  });
  try {
    const { response, body } = await json<{ error: string }>(
      fixture.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'wrong' }),
      },
    );
    assert.equal(response.status, 401);
    assert.equal(body.error, 'Incorrect username or password.');
  } finally {
    await closeFixture(fixture);
  }
});

test('session login is unavailable when DSM is not configured', async () => {
  const fixture = await runFixture({ authEnabled: false, playbackUrl: null });
  try {
    const { response, body } = await json<{ error: string }>(
      fixture.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'secret' }),
      },
    );
    assert.equal(response.status, 503);
    assert.match(body.error, /not configured/i);
    const status = await json<{
      playbackEnabled: boolean;
      audioStationLinkEnabled: boolean;
    }>(fixture.server.baseUrl, '/api/status');
    assert.equal(status.body.playbackEnabled, false);
    assert.equal(status.body.audioStationLinkEnabled, false);
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /api/playlists lists shared lists anonymously and personal lists after sign-in', async () => {
  const anonymous = await json<PlaylistsResponse>(
    main.server.baseUrl,
    '/api/playlists',
  );
  assert.equal(anonymous.response.status, 200);
  assert.deepEqual(anonymous.body.personal, []);
  assert.deepEqual(anonymous.body.pinned, []);
  assert.deepEqual(
    anonymous.body.shared.map((playlist) => playlist.name),
    ['Boogie Nite', 'Versions - Bob Dylan'],
  );
  assert.equal(
    anonymous.body.shared.find((playlist) => playlist.type === 'smart')?.query,
    'composer:"Bob Dylan" AND NOT(artist:"Bob Dylan")',
  );

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);

  const signedIn = await json<PlaylistsResponse>(
    main.server.baseUrl,
    '/api/playlists',
    { headers: { Cookie: cookie } },
  );
  assert.equal(signedIn.response.status, 200);
  assert.deepEqual(
    signedIn.body.personal.map((playlist) => playlist.name),
    ['FIXME', 'FIXME CHARACTERS'],
  );
  assert.deepEqual(
    signedIn.body.shared.map((playlist) => playlist.name),
    ['Boogie Nite', 'Versions - Bob Dylan'],
  );
  assert.deepEqual(
    signedIn.body.pinned.map((playlist) => playlist.name),
    ['Boogie Nite'],
  );
  assert.equal(
    signedIn.body.personal.find((playlist) => playlist.type === 'smart')
      ?.query,
    'track:"FIXME"',
  );
});

test('GET /api/pins requires sign-in and returns supported pins', async () => {
  const anonymous = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/pins',
  );
  assert.equal(anonymous.response.status, 401);

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);

  const { response, body } = await json<PinsResponse>(
    main.server.baseUrl,
    '/api/pins',
    { headers: { Cookie: cookie } },
  );
  assert.equal(response.status, 200);
  assert.equal(body.total, 3);
  assert.equal(body.allTotal, 3);
  assert.deepEqual(
    body.pins.map((pin) => pin.type),
    ['album', 'artist', 'genre'],
  );
  assert.equal(body.pins[0]?.album?.album, 'Abbey Road');
  assert.equal(body.pins[1]?.query, 'artist:"The Beatles"');
  assert.equal(
    body.pins[2]?.query,
    'genre:"Rock" AND region:"USA"',
  );
});

test('GET /api/pins filters pins by the current album search', async () => {
  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);

  const pins = async (q: string): Promise<PinsResponse> => {
    const { response, body } = await json<PinsResponse>(
      main.server.baseUrl,
      `/api/pins?q=${encodeURIComponent(q)}`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(response.status, 200);
    return body;
  };

  const byAlbum = await pins('album:"abbey road"');
  assert.equal(byAlbum.total, 2);
  assert.equal(byAlbum.allTotal, 3);
  assert.deepEqual(
    byAlbum.pins.map((pin) => pin.type),
    ['album', 'artist'],
  );

  // Facet terms are part of the query; genre:"Rock" matches the album and
  // artist pins through Abbey Road but not the Rock+USA genre pin.
  const byGenre = await pins('genre:"Rock"');
  assert.equal(byGenre.total, 2);
  assert.equal(byGenre.allTotal, 3);
  assert.deepEqual(
    byGenre.pins.map((pin) => pin.type),
    ['album', 'artist'],
  );

  const noMatches = await pins('album:"kind of blue"');
  assert.equal(noMatches.total, 0);
  assert.equal(noMatches.allTotal, 3);
  assert.deepEqual(noMatches.pins, []);

  // An implicit keyword phrase that matches no pins falls back to all words.
  const phraseFallback = await pins('harrison beatles');
  assert.equal(phraseFallback.fallback, 'all-words');
  assert.equal(phraseFallback.total, 2);
  assert.deepEqual(
    phraseFallback.pins.map((pin) => pin.type),
    ['album', 'artist'],
  );

  const quotedPhrase = await pins('"harrison beatles"');
  assert.equal(quotedPhrase.total, 0);
  assert.equal(quotedPhrase.fallback, undefined);
});

test('GET /api/pins matches genre pins against the current search', async () => {
  const fixture = await runFixture({
    extraRows: [
      {
        album: 'Rock USA Sampler',
        artist: 'Various Artists',
        year: 2020,
        track_count: 1,
        duration: 200,
        latest: '2024-01-01T00:00:00',
        genres: 'Rock,USA',
        track_artists: ['Various Artists'],
        composers: [],
        comments: null,
        cover_path: '',
        title_track: false,
      },
    ],
  });
  try {
    const login = await json<{ account: string }>(
      fixture.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'secret' }),
      },
    );
    const cookie = cookieFrom(login.response);
    assert.ok(cookie);

    const fetchPins = async (q: string): Promise<PinsResponse> => {
      const { response, body } = await json<PinsResponse>(
        fixture.server.baseUrl,
        `/api/pins?q=${encodeURIComponent(q)}`,
        { headers: { Cookie: cookie } },
      );
      assert.equal(response.status, 200);
      return body;
    };

    // Only the genre pin targets an album carrying both terms.
    const rockUsa = await fetchPins('genre:"Rock" AND region:"USA"');
    assert.equal(rockUsa.total, 1);
    assert.equal(rockUsa.allTotal, 3);
    assert.deepEqual(
      rockUsa.pins.map((pin) => pin.type),
      ['genre'],
    );

    const jazz = await fetchPins('genre:"Jazz"');
    assert.equal(jazz.total, 0);
    assert.equal(jazz.allTotal, 3);
    assert.deepEqual(jazz.pins, []);
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /api/playlists/:id/tracks paginates and protects personal lists', async () => {
  const sharedId = encodeURIComponent('playlist_shared_normal/boogie');
  const shared = await json<PlaylistTracksResponse>(
    main.server.baseUrl,
    `/api/playlists/${sharedId}/tracks?offset=1&limit=1`,
  );
  assert.equal(shared.response.status, 200);
  assert.equal(shared.body.playlist.name, 'Boogie Nite');
  assert.equal(shared.body.total, 3);
  assert.equal(shared.body.offset, 1);
  assert.equal(shared.body.limit, 1);
  assert.deepEqual(
    shared.body.tracks.map((track) => track.title),
    ['Something'],
  );
  assert.equal(shared.body.tracks[0]?.musicId, 2);

  const personalId = encodeURIComponent('playlist_personal_normal/fixme');
  const anonymous = await json<{ error: string }>(
    main.server.baseUrl,
    `/api/playlists/${personalId}/tracks`,
  );
  assert.equal(anonymous.response.status, 401);

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);
  const personal = await json<PlaylistTracksResponse>(
    main.server.baseUrl,
    `/api/playlists/${personalId}/tracks?limit=2`,
    { headers: { Cookie: cookie } },
  );
  assert.equal(personal.response.status, 200);
  assert.equal(personal.body.playlist.name, 'FIXME');
  assert.equal(personal.body.total, 3);
  assert.equal(personal.body.tracks.length, 2);

  const invalid = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/playlists/not-a-playlist/tracks',
  );
  assert.equal(invalid.response.status, 400);

  const missing = await json<{ error: string }>(
    main.server.baseUrl,
    `/api/playlists/${encodeURIComponent('playlist_shared_normal/missing')}/tracks`,
  );
  assert.equal(missing.response.status, 404);
});

test('playlist endpoints report 503 without a service account or session', async () => {
  const fixture = await runFixture({ playlistsEnabled: false });
  try {
    const list = await json<{ error: string }>(
      fixture.server.baseUrl,
      '/api/playlists',
    );
    assert.equal(list.response.status, 503);

    const tracks = await json<{ error: string }>(
      fixture.server.baseUrl,
      `/api/playlists/${encodeURIComponent('playlist_shared_normal/boogie')}/tracks`,
    );
    assert.equal(tracks.response.status, 503);
  } finally {
    await closeFixture(fixture);
  }
});

test('PAGE_SIZE drives the status page size and API defaults', async () => {
  const fixture = await runFixture({ pageSize: 24 });
  try {
    const status = await json<StatusResponse>(
      fixture.server.baseUrl,
      '/api/status',
    );
    assert.equal(status.body.pageSize, 24);

    const albumPage = await albums(fixture.server.baseUrl, '/api/albums');
    assert.equal(albumPage.limit, 24);
    assert.ok(albumPage.albums.length <= 24);

    const trackPage = await json<TrackSearchResponse>(
      fixture.server.baseUrl,
      '/api/tracks',
    );
    assert.equal(trackPage.body.limit, 24);

    const playbackPage = await json<TrackSearchResponse>(
      fixture.server.baseUrl,
      '/api/playback/tracks?mode=tracks',
    );
    assert.equal(playbackPage.body.limit, 24);
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /api/genres returns separate genre, region, and series facets', async () => {
  const [facets, status] = await Promise.all([
    json<GenresResponse>(main.server.baseUrl, '/api/genres'),
    json<StatusResponse>(main.server.baseUrl, '/api/status'),
  ]);
  assert.equal(facets.response.status, 200);
  assert.equal(facets.body.totalAlbums, status.body.albumCount);
  assert.equal(facets.body.libraryVersion, status.body.libraryVersion);

  assert.ok(facets.body.genres.length > 0);
  assert.ok(facets.body.regions.length > 0);
  assert.ok(facets.body.genres.every((genre) => genre.albumCount > 0));
  assert.ok(facets.body.regions.every((region) => region.albumCount > 0));
  for (const facet of [
    ...facets.body.genres,
    ...facets.body.regions,
    ...facets.body.series,
  ]) {
    assert.equal(typeof facet.trackCount, 'number', facet.name);
    assert.ok(facet.trackCount >= facet.albumCount, facet.name);
  }
  assert.ok(facets.body.genres.some((genre) => genre.name === 'Rock'));
  assert.ok(facets.body.genres.every((genre) => genre.name !== 'Brazil'));
  assert.ok(facets.body.regions.some((region) => region.name === 'Brazil'));
  assert.ok(facets.body.regions.some((region) => region.name === 'England'));
  assert.ok(facets.body.regions.some((region) => region.name === 'Corsica'));
  assert.ok(facets.body.regions.some((region) => region.name === 'Catalonia'));
  assert.ok(
    facets.body.series.some(
      (serie) => serie.name === 'Blue Note' && serie.albumCount === 1,
    ),
  );
  assert.ok(
    facets.body.series.some(
      (serie) => serie.name === 'Rock Candy' && serie.albumCount === 1,
    ),
  );
});

test('track folder series appear only in Tracks results', async () => {
  const fixture = await runFixture({
    trackSeries: new Map([['Abbey Road', 'Covers Collection']]),
  });
  try {
    const facets = await json<GenresResponse>(
      fixture.server.baseUrl,
      '/api/genres',
    );
    const serie = facets.body.series.find(
      (entry) => entry.name === 'Covers Collection',
    );
    assert.ok(serie);
    assert.equal(serie.albumCount, 0);
    assert.ok(serie.trackCount > 0);

    const tracks = await trackSearch(
      fixture.server.baseUrl,
      `/api/tracks?q=${encodeURIComponent('serie:"Covers Collection"')}`,
    );
    assert.ok(tracks.total > 0);
    assert.ok(
      tracks.tracks.every((track) =>
        track.series.includes('Covers Collection'),
      ),
    );

    const visible = await albums(
      fixture.server.baseUrl,
      `/api/albums?q=${encodeURIComponent('serie:"Covers Collection"')}`,
    );
    assert.equal(visible.total, 0);
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /api/albums lists, sorts, paginates, and clamps parameters', async () => {
  const all = await albums(main.server.baseUrl, '/api/albums');
  assert.ok(all.total > 0);
  assert.equal(all.offset, 0);
  assert.equal(all.limit, 48);
  assert.equal(all.albums.length, Math.min(all.limit, all.total));

  const full = await albums(
    main.server.baseUrl,
    '/api/albums?sort=album&order=asc&limit=200',
  );
  assert.ok(full.total > 0);
  for (let index = 1; index < full.albums.length; index += 1) {
    const previous = full.albums[index - 1];
    const current = full.albums[index];
    assert.ok(previous);
    assert.ok(current);
    assert.ok(collator.compare(previous.album, current.album) <= 0);
  }

  const offset = Math.min(2, Math.max(0, full.albums.length - 1));
  const page = await albums(
    main.server.baseUrl,
    `/api/albums?sort=album&order=asc&offset=${offset}&limit=2`,
  );
  assert.equal(page.total, full.total);
  assert.equal(page.offset, offset);
  assert.equal(page.limit, 2);
  assert.deepEqual(
    albumKeys(page.albums),
    albumKeys(full.albums.slice(offset, offset + 2)),
  );

  const max = await albums(main.server.baseUrl, '/api/albums?limit=999');
  assert.equal(max.limit, 200);
  const min = await albums(main.server.baseUrl, '/api/albums?limit=0');
  assert.equal(min.limit, 1);

  const invalidSort = await albums(
    main.server.baseUrl,
    '/api/albums?sort=bogus&limit=1',
  );
  assert.equal(invalidSort.total, all.total);
});

test('GET /api/artists aggregates matching album artists', async () => {
  const read = async (search: string): Promise<ArtistsResponse> => {
    const response = await fetch(
      `${main.server.baseUrl}/api/artists?${search}`,
    );
    assert.equal(response.status, 200);
    return (await response.json()) as ArtistsResponse;
  };

  const all = await read('limit=5');
  assert.ok(all.total > 1);
  assert.equal(all.artists.length, 5);
  for (let index = 1; index < all.artists.length; index += 1) {
    const previous = all.artists[index - 1];
    const current = all.artists[index];
    assert.ok(previous);
    assert.ok(current);
    assert.ok(
      previous.name.localeCompare(current.name, 'en', {
        sensitivity: 'base',
      }) <= 0,
    );
    assert.ok(current.albumCount > 0);
    assert.ok(current.trackCount > 0);
  }

  const songhai = await read(
    `q=${encodeURIComponent('album:"songhai"')}&limit=10`,
  );
  assert.equal(songhai.total, 3);
  assert.deepEqual(
    songhai.artists.map((artist) => artist.name),
    ['Danny Thompson', 'Ketama', 'Toumani Diabaté'],
  );
  assert.ok(songhai.artists.every((artist) => artist.albumCount === 1));
  assert.ok(songhai.artists.every((artist) => artist.trackCount === 7));

  const single = await read(
    `q=${encodeURIComponent('album:"kind of blue"')}&limit=10`,
  );
  assert.equal(single.total, 1);
  assert.equal(single.artists[0]?.name, 'Miles Davis');

  const page = await read('offset=1&limit=2');
  assert.deepEqual(
    page.artists.map((artist) => artist.name),
    all.artists.slice(1, 3).map((artist) => artist.name),
  );

  const clamped = await read('limit=999');
  assert.equal(clamped.limit, 200);
});

test('albumartist: is a substring field and == matches parsed album artists', async () => {
  const readAlbums = (q: string) =>
    albums(main.server.baseUrl, `/api/albums?q=${encodeURIComponent(q)}`);

  const miles = await readAlbums('albumartist:"Miles Davis"');
  assert.equal(miles.total, 1);
  assert.equal(miles.albums[0]?.album, 'Kind of Blue');

  const coltrane = await readAlbums('albumartist:"John Coltrane"');
  assert.equal(coltrane.total, 2);

  // Substring and whole-word matching.
  assert.equal((await readAlbums('albumartist:Miles')).total, 1);
  assert.equal((await readAlbums('albumartist:coltrane')).total, 2);
  assert.equal((await readAlbums('albumartist:Beatles')).total, 1);
  assert.equal((await readAlbums('albumartist:=beatles')).total, 1);

  // Exact parsed-identity containment; track-level guest credits excluded.
  assert.equal((await readAlbums('albumartist:=="Miles"')).total, 0);
  assert.equal((await readAlbums('albumartist:=="Miles Davis"')).total, 1);
  assert.equal((await readAlbums('albumartist:=="John Coltrane"')).total, 2);
  assert.equal((await readAlbums('albumartist:=="Beatles"')).total, 0);
  assert.equal((await readAlbums('albumartist:=="The Beatles"')).total, 1);
  assert.equal((await readAlbums('albumartist:clapton')).total, 0);
  assert.equal((await readAlbums('albumartist:=="Eric Clapton"')).total, 0);
  assert.deepEqual(
    (
      await readAlbums(
        'albumartist:=="Ketama, Toumani Diabaté, Danny Thompson"',
      )
    ).albums.map((album) => album.album),
    ['Songhai'],
  );
  assert.deepEqual(
    (await readAlbums('albumartist:=="Ketama"')).albums.map(
      (album) => album.album,
    ),
    ['Songhai'],
  );

  const credit = await readAlbums('artist:coltrane');
  assert.equal(credit.total, 3);
  assert.ok(credit.albums.some((album) => album.album === 'Kind of Blue'));

  const combined = await readAlbums(
    'artist:coltrane albumartist:=="Miles Davis"',
  );
  assert.equal(combined.total, 1);
  assert.equal(combined.albums[0]?.album, 'Kind of Blue');

  const artistsResponse = await fetch(
    `${main.server.baseUrl}/api/artists?q=${encodeURIComponent('artist:coltrane')}&limit=10`,
  );
  assert.equal(artistsResponse.status, 200);
  const artistsBody = (await artistsResponse.json()) as ArtistsResponse;
  assert.equal(artistsBody.total, 2);
  const byName = new Map(
    artistsBody.artists.map((artist) => [artist.name, artist]),
  );
  assert.equal(byName.get('Miles Davis')?.albumCount, 1);
  assert.equal(byName.get('John Coltrane')?.albumCount, 2);

  // Clicking a card adds exact albumartist:== on top of the current search;
  // the resulting total equals the card's album count.
  for (const artist of artistsBody.artists) {
    const clicked = await readAlbums(
      `(artist:coltrane) AND albumartist:=="${artist.name}"`,
    );
    assert.equal(clicked.total, artist.albumCount);
  }

  const tracksResult = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('albumartist:=="Miles Davis"')}&limit=200`,
  );
  assert.equal(tracksResult.total, 5);
  assert.ok(
    tracksResult.tracks.every((track) => track.album === 'Kind of Blue'),
  );

  const album = await findAlbum(main.server.baseUrl, 'Kind of Blue');
  const dialog = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('albumartist:=="Miles Davis"')}`,
  );
  assert.equal(dialog.response.status, 200);
  assert.ok(dialog.body.tracks.length > 0);
  assert.ok(dialog.body.tracks.every((track) => track.matches));

  const wrongDialog = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('albumartist:=="John Coltrane"')}`,
  );
  assert.equal(wrongDialog.response.status, 200);
  assert.ok(wrongDialog.body.tracks.every((track) => !track.matches));
});

test('whole-field == filters albums, tracks, and album-dialog tracks', async () => {
  const readAlbums = (q: string) =>
    albums(main.server.baseUrl, `/api/albums?q=${encodeURIComponent(q)}`);

  assert.deepEqual(
    (await readAlbums('artist:=="The Beatles feat. Eric Clapton"')).albums.map(
      (album) => album.album,
    ),
    ['Abbey Road'],
  );
  assert.deepEqual(
    (await readAlbums('artist:=="Eric Clapton"')).albums.map(
      (album) => album.album,
    ),
    ['Abbey Road'],
  );
  assert.equal((await readAlbums('artist:=="Clapton"')).total, 0);
  assert.equal(
    (await readAlbums('composer:=="Lennon"')).total,
    0,
  );
  assert.ok((await readAlbums('composer:=="John Lennon"')).total > 0);
  assert.equal(
    (await readAlbums('album:=="Kind of Blue"')).total,
    1,
  );
  assert.equal(
    (await readAlbums('album:=="Kind of Blue // Bonus"')).total,
    0,
  );
  assert.equal(
    (await readAlbums('track:=="Come Together"')).total,
    1,
  );
  assert.equal((await readAlbums('track:=="Come"')).total, 0);
  assert.equal((await readAlbums('=="Kind of Blue"')).total, 1);

  const tracksResult = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('artist:=="The Beatles feat. Eric Clapton"')}&limit=200`,
  );
  assert.deepEqual(
    tracksResult.tracks.map((track) => track.title),
    ['While My Guitar Gently Weeps'],
  );
  const exactTitle = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('track:=="Come Together"')}&limit=200`,
  );
  assert.deepEqual(
    exactTitle.tracks.map((track) => track.title),
    ['Come Together'],
  );

  const album = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const dialog = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('composer:=="John Lennon"')}`,
  );
  assert.equal(dialog.response.status, 200);
  assert.deepEqual(
    dialog.body.tracks
      .filter((track) => track.matches)
      .map((track) => track.title),
    ['Come Together', 'Come Together (Take 1)'],
  );
  const artistDialog = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('artist:=="Eric Clapton"')}`,
  );
  assert.deepEqual(
    artistDialog.body.tracks
      .filter((track) => track.matches)
      .map((track) => track.title),
    ['While My Guitar Gently Weeps'],
  );
});

test('equals operator matches whole words through the API', async () => {
  const whole = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:=road')}`,
  );
  assert.equal(whole.total, 3);
  assert.equal(whole.fallback, undefined);
  assert.ok(whole.albums.some((album) => album.album === 'Abbey Road'));

  const partial = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:=roa')}`,
  );
  assert.equal(partial.total, 0);
  assert.ok(
    (
      await albums(
        main.server.baseUrl,
        `/api/albums?q=${encodeURIComponent('album:roa')}`,
      )
    ).total > 0,
  );

  const boolean = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:=road AND artist:=beatles')}`,
  );
  assert.equal(boolean.total, 1);
  assert.equal(boolean.albums[0]?.album, 'Abbey Road');

  const partialTracks = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('composer:=jobi')}`,
  );
  assert.equal(partialTracks.total, 0);

  const wholeTracks = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('track:=guitar')}`,
  );
  assert.equal(wholeTracks.total, 1);
  assert.equal(wholeTracks.tracks[0]?.title, 'While My Guitar Gently Weeps');
});

test('unquoted keyword phrases fall back to all-words AND with metadata', async () => {
  const fallbackAlbums = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('miles coltrane')}`,
  );
  assert.equal(fallbackAlbums.total, 1);
  assert.equal(fallbackAlbums.fallback, 'all-words');
  assert.equal(fallbackAlbums.albums[0]?.album, 'Kind of Blue');

  const quotedAlbums = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('"miles coltrane"')}`,
  );
  assert.equal(quotedAlbums.total, 0);
  assert.equal(quotedAlbums.fallback, undefined);

  const exactAlbums = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('miles AND coltrane')}`,
  );
  assert.equal(exactAlbums.total, 1);
  assert.equal(exactAlbums.fallback, undefined);

  const artistsResponse = await json<ArtistsResponse>(
    main.server.baseUrl,
    `/api/artists?q=${encodeURIComponent('miles coltrane')}&limit=10`,
  );
  assert.equal(artistsResponse.response.status, 200);
  assert.equal(artistsResponse.body.total, 1);
  assert.equal(artistsResponse.body.artists[0]?.name, 'Miles Davis');
  assert.equal(artistsResponse.body.fallback, 'all-words');

  const quotedArtists = await json<ArtistsResponse>(
    main.server.baseUrl,
    `/api/artists?q=${encodeURIComponent('"miles coltrane"')}&limit=10`,
  );
  assert.equal(quotedArtists.body.total, 0);
  assert.equal(quotedArtists.body.fallback, undefined);

  const tracksResponse = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('guitar harrison')}&limit=200`,
  );
  assert.equal(tracksResponse.total, 1);
  assert.equal(tracksResponse.fallback, 'all-words');
  assert.equal(tracksResponse.tracks[0]?.title, 'While My Guitar Gently Weeps');

  const quotedTracks = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('"guitar harrison"')}&limit=200`,
  );
  assert.equal(quotedTracks.total, 0);
  assert.equal(quotedTracks.fallback, undefined);

  const playbackAlbums = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=albums&q=${encodeURIComponent('miles coltrane')}&limit=200`,
  );
  assert.equal(playbackAlbums.total, 5);
  assert.equal(playbackAlbums.fallback, 'all-words');
  assert.ok(
    playbackAlbums.tracks.every((track) => track.album === 'Kind of Blue'),
  );

  const playbackTracks = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=tracks&q=${encodeURIComponent('guitar harrison')}&limit=200`,
  );
  assert.equal(playbackTracks.total, 1);
  assert.equal(playbackTracks.fallback, 'all-words');
});

test('album dialog track filtering applies the phrase fallback per album', async () => {
  const album = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const fallback = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('beatles harrison')}`,
  );
  assert.equal(fallback.response.status, 200);
  assert.equal(fallback.body.fallback, 'all-words');
  const matchedTitles = fallback.body.tracks
    .filter((track) => track.matches)
    .map((track) => track.title);
  assert.ok(matchedTitles.includes('Something'));
  assert.ok(matchedTitles.includes('While My Guitar Gently Weeps'));

  const quoted = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent('"beatles harrison"')}`,
  );
  assert.equal(quoted.response.status, 200);
  assert.equal(quoted.body.fallback, undefined);
  assert.ok(quoted.body.tracks.every((track) => !track.matches));
});

test('album dialog matching includes contributing tracks when no full track match exists', async () => {
  const album = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const dialog = async (q: string) =>
    json<TracksResponse>(
      main.server.baseUrl,
      `/api/albums/${encodeURIComponent(album.key)}/tracks?q=${encodeURIComponent(q)}`,
    );

  // The album matches john + george in its aggregate metadata, but no single
  // track has both. More than one positive term on separate tracks still
  // reports the contributing tracks as matching.
  const contributors = await dialog('john george');
  assert.equal(contributors.body.fallback, 'all-words');
  const matchedTitles = contributors.body.tracks
    .filter((track) => track.matches)
    .map((track) => track.title);
  assert.deepEqual(matchedTitles, [
    'Come Together',
    'Something',
    'While My Guitar Gently Weeps',
    'Come Together (Take 1)',
  ]);

  // Explicit quotes remain strict.
  const quoted = await dialog('"john george"');
  assert.equal(quoted.body.fallback, undefined);
  assert.ok(quoted.body.tracks.every((track) => !track.matches));

  // Contributor matching also applies to a non-fallback fielded AND query.
  const fielded = await dialog(
    'composer:"John Lennon" composer:"George Harrison"',
  );
  assert.equal(fielded.body.fallback, undefined);
  assert.deepEqual(
    fielded.body.tracks
      .filter((track) => track.matches)
      .map((track) => track.title),
    matchedTitles,
  );

  // When full-query matches exist, only those are marked; contributors do not
  // widen the list.
  const full = await dialog('beatles harrison');
  assert.equal(full.body.fallback, 'all-words');
  assert.deepEqual(
    full.body.tracks
      .filter((track) => track.matches)
      .map((track) => track.title),
    ['Something', 'While My Guitar Gently Weeps'],
  );
});

test('sort fields and orders produce the requested direction', async () => {
  const descending = await albums(
    main.server.baseUrl,
    '/api/albums?sort=artist&limit=200',
  );
  for (let index = 1; index < descending.albums.length; index += 1) {
    const previous = descending.albums[index - 1];
    const current = descending.albums[index];
    assert.ok(previous);
    assert.ok(current);
    assert.ok(collator.compare(previous.artist, current.artist) >= 0);
  }

  const ascending = await albums(
    main.server.baseUrl,
    '/api/albums?sort=artist&order=asc&limit=200',
  );
  for (let index = 1; index < ascending.albums.length; index += 1) {
    const previous = ascending.albums[index - 1];
    const current = ascending.albums[index];
    assert.ok(previous);
    assert.ok(current);
    assert.ok(collator.compare(previous.artist, current.artist) <= 0);
  }

  const oldest = await albums(
    main.server.baseUrl,
    '/api/albums?sort=released&order=asc&limit=200',
  );
  const years = oldest.albums.map((album) => album.year);
  const known = years.filter((year): year is number => year !== null);
  assert.deepEqual(known, [...known].sort((a, b) => a - b));
  let seenNull = false;
  for (const year of years) {
    if (year === null) seenNull = true;
    else assert.ok(!seenNull, 'known years must precede missing ones');
  }

  const newest = await albums(
    main.server.baseUrl,
    '/api/albums?sort=released&limit=200',
  );
  const newestYears = newest.albums
    .map((album) => album.year)
    .filter((year): year is number => year !== null);
  assert.deepEqual(newestYears, [...newestYears].sort((a, b) => b - a));

  const invalidOrder = await albums(
    main.server.baseUrl,
    '/api/albums?sort=album&order=bogus&limit=1',
  );
  assert.equal(invalidOrder.total, descending.total);
});

test('random sorting is seeded and stable across pages', async () => {
  const first = await albums(
    main.server.baseUrl,
    '/api/albums?sort=random&seed=42&limit=5',
  );
  const second = await albums(
    main.server.baseUrl,
    '/api/albums?sort=random&seed=42&offset=5&limit=5',
  );
  const full = await albums(
    main.server.baseUrl,
    '/api/albums?sort=random&seed=42&limit=20',
  );
  assert.deepEqual(
    [...first.albums, ...second.albums].map((album) => album.key),
    full.albums.slice(0, 10).map((album) => album.key),
  );

  const other = await albums(
    main.server.baseUrl,
    '/api/albums?sort=random&seed=43&limit=20',
  );
  assert.notDeepEqual(
    full.albums.map((album) => album.key),
    other.albums.map((album) => album.key),
  );
  assert.deepEqual(
    full.albums.map((album) => album.key).sort(),
    other.albums.map((album) => album.key).sort(),
  );

  // Order is ignored for a seeded shuffle.
  const ascending = await albums(
    main.server.baseUrl,
    '/api/albums?sort=random&seed=42&order=asc&limit=20',
  );
  assert.deepEqual(
    ascending.albums.map((album) => album.key),
    full.albums.map((album) => album.key),
  );

  const tracksFirst = await trackSearch(
    main.server.baseUrl,
    '/api/tracks?sort=random&seed=7&limit=5',
  );
  const tracksSecond = await trackSearch(
    main.server.baseUrl,
    '/api/tracks?sort=random&seed=7&offset=5&limit=5',
  );
  const tracksFull = await trackSearch(
    main.server.baseUrl,
    '/api/tracks?sort=random&seed=7&limit=10',
  );
  assert.deepEqual(
    [...tracksFirst.tracks, ...tracksSecond.tracks].map((track) => track.id),
    tracksFull.tracks.map((track) => track.id),
  );

  const playback = await trackSearch(
    main.server.baseUrl,
    '/api/playback/tracks?mode=tracks&sort=random&seed=7&limit=10',
  );
  assert.deepEqual(
    playback.tracks.map((track) => track.id),
    tracksFull.tracks.map((track) => track.id),
  );
});

test('GET /api/tracks lists, searches, sorts, and paginates', async () => {
  const all = await trackSearch(main.server.baseUrl, '/api/tracks');
  assert.ok(all.total > 0);
  assert.equal(all.offset, 0);
  assert.equal(all.limit, 48);
  assert.ok(all.total > all.limit);
  assert.equal(all.tracks.length, all.limit);

  const page = await trackSearch(
    main.server.baseUrl,
    '/api/tracks?sort=album&order=asc&offset=5&limit=3',
  );
  assert.equal(page.total, all.total);
  assert.equal(page.offset, 5);
  assert.equal(page.limit, 3);
  assert.equal(page.tracks.length, 3);

  const max = await trackSearch(main.server.baseUrl, '/api/tracks?limit=999');
  assert.equal(max.limit, 200);
  const min = await trackSearch(main.server.baseUrl, '/api/tracks?limit=0');
  assert.equal(min.limit, 1);

  const unknownSort = await trackSearch(
    main.server.baseUrl,
    '/api/tracks?sort=bogus&limit=1',
  );
  assert.equal(unknownSort.total, all.total);

  const soWhat = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('track:"so what"')}`,
  );
  assert.equal(soWhat.total, 1);
  const track = soWhat.tracks[0];
  assert.ok(track);
  assert.equal(track.title, 'So What');
  assert.equal(track.artist, 'Miles Davis');
  assert.deepEqual(track.artists, ['Miles Davis']);
  assert.equal(track.album, 'Kind of Blue');
  assert.equal(track.albumArtist, 'Miles Davis');
  assert.equal(track.duration, 200);
  assert.equal(track.playable, true);
  assert.deepEqual(track.genres, ['Jazz']);
  assert.deepEqual(track.regions, []);
  assert.ok(track.albumKey.length > 0);

  const unsupported = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('track:"maxwell\'s silver hammer"')}`,
  );
  assert.equal(unsupported.total, 1);
  assert.equal(unsupported.tracks[0]?.playable, false);
});

test('GET /api/playback/tracks flattens album results to tracks', async () => {
  const query = encodeURIComponent('artist:"the beatles"');
  const tracksMode = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=tracks&q=${query}&limit=200`,
  );
  const directTracks = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${query}&limit=200`,
  );
  assert.equal(tracksMode.total, directTracks.total);
  assert.deepEqual(
    tracksMode.tracks.map((track) => track.id),
    directTracks.tracks.map((track) => track.id),
  );

  const albumsMode = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=albums&q=${query}&limit=200`,
  );
  assert.equal(albumsMode.total, 20);
  assert.equal(albumsMode.tracks.length, 20);
  assert.ok(
    albumsMode.tracks.every((track) => track.album === 'Abbey Road'),
  );
  assert.equal(albumsMode.tracks[0]?.title, 'Come Together');
  assert.equal(
    new Set(albumsMode.tracks.map((track) => track.albumKey)).size,
    1,
  );

  const firstPage = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=albums&q=${query}&limit=5&offset=0`,
  );
  const secondPage = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=albums&q=${query}&limit=5&offset=5`,
  );
  assert.equal(firstPage.tracks.length, 5);
  assert.equal(secondPage.tracks.length, 5);
  assert.equal(firstPage.total, 20);
  assert.equal(secondPage.total, 20);
  const ids = new Set(firstPage.tracks.map((track) => track.id));
  assert.ok(secondPage.tracks.every((track) => !ids.has(track.id)));

  const empty = await trackSearch(
    main.server.baseUrl,
    '/api/playback/tracks?mode=albums&limit=1',
  );
  assert.equal(empty.total, main.context.index.trackCount);

  const invalid = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/playback/tracks?mode=singles',
  );
  assert.equal(invalid.response.status, 400);

  const clamped = await trackSearch(
    main.server.baseUrl,
    '/api/playback/tracks?mode=tracks&limit=0',
  );
  assert.equal(clamped.limit, 1);
});

test('album-mode playback preserves album order and flattens each album', async () => {
  const query = encodeURIComponent('genre:jazz');
  const albumResponse = await albums(
    main.server.baseUrl,
    `/api/albums?q=${query}&sort=album&limit=200`,
  );
  const playback = await trackSearch(
    main.server.baseUrl,
    `/api/playback/tracks?mode=albums&q=${query}&sort=album&limit=200`,
  );

  const seen: string[] = [];
  for (const track of playback.tracks) {
    if (seen.at(-1) !== track.albumKey) seen.push(track.albumKey);
  }
  assert.deepEqual(
    seen,
    albumResponse.albums.map((album) => album.key),
  );

  for (const album of albumResponse.albums) {
    const tracks = playback.tracks.filter(
      (track) => track.albumKey === album.key,
    );
    assert.equal(tracks.length, album.trackCount);
  }
});

test('GET /api/tracks uses album-level genre filters', async () => {
  const jazzTracks = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('genre:jazz')}&limit=200`,
  );
  const jazzAlbums = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('genre:jazz')}&limit=200`,
  );
  assert.equal(
    jazzTracks.total,
    jazzAlbums.albums.reduce((sum, album) => sum + album.trackCount, 0),
  );
  assert.ok(jazzTracks.tracks.every((track) => track.genres.includes('Jazz')));

  const partial = await trackSearch(
    main.server.baseUrl,
    `/api/tracks?q=${encodeURIComponent('genre:jaz')}`,
  );
  assert.equal(partial.total, 0);
});

test('GET /api/albums/:key returns one album or 404', async () => {
  const album = await findAlbum(main.server.baseUrl, 'Kind of Blue');
  const { response, body } = await json<AlbumSummary>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(album.key)}`,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(body, album);

  const missing = await fetch(
    `${main.server.baseUrl}/api/albums/not-a-real-key`,
  );
  assert.equal(missing.status, 404);
});

test('track: in album search finds albums containing a matching track', async () => {
  const result = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('track:"freddie freeloader"')}`,
  );
  assert.equal(result.total, 1);
  assert.equal(result.albums[0]?.album, 'Kind of Blue');
});

test('obsolete genre and region parameters are ignored', async () => {
  const all = await albums(main.server.baseUrl, '/api/albums?limit=1');
  const ignored = await albums(
    main.server.baseUrl,
    '/api/albums?genre=Jazz&genreMode=all&region=Brazil&regionMode=all&limit=1',
  );
  assert.equal(ignored.total, all.total);
});

test('GET /api/albums includes the album series', async () => {
  const blueTrain = await findAlbum(
    main.server.baseUrl,
    'Blue Train {Blue Note}',
  );
  assert.deepEqual(blueTrain.series, ['Blue Note']);

  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  assert.deepEqual(abbey.series, []);
});

test('GET /api/albums aggregates and deduplicates track comments', async () => {
  const all = await albums(main.server.baseUrl, '/api/albums?limit=200');
  assert.ok(all.albums.every((album) => Array.isArray(album.comments)));

  // "Abbey Road" merges the main and bonus-disc source titles. The shared
  // URL appears once; each source's own comment is kept.
  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  assert.deepEqual(abbey.comments, [
    'Bonus disc notes',
    'https://example.com/abbey-road',
    'Original mix notes',
  ]);

  const kindOfBlue = await findAlbum(main.server.baseUrl, 'Kind of Blue');
  assert.deepEqual(kindOfBlue.comments, ['UDSACD 2122']);
});

test('GET /api/albums applies the search expression and combines with tags', async () => {
  const composer = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('composer:jobim')}`,
  );
  assert.ok(composer.total > 0);
  assert.ok(
    composer.albums.some((album) => album.album === 'Getz/Gilberto'),
  );

  const genre = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('genre:jazz')}`,
  );
  assert.ok(genre.total > 0);
  assert.ok(genre.albums.every((album) => album.genres.includes('Jazz')));

  const region = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('region:brazil')}`,
  );
  assert.ok(region.total > 0);
  assert.ok(region.albums.every((album) => album.regions.includes('Brazil')));

  const serie = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('serie:"blue note"')}`,
  );
  assert.ok(
    serie.albums.some((album) => album.album === 'Blue Train {Blue Note}'),
  );

  const label = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('label:"rock candy"')}`,
  );
  assert.ok(
    label.albums.some((album) =>
      album.album.startsWith('A Love Supreme {Rock Candy}'),
    ),
  );

  const phrase = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:"abbey road"')}`,
  );
  assert.ok(phrase.total > 0);
  for (const album of phrase.albums) {
    assert.match(album.album.toLowerCase(), /abbey road/);
  }

  const albumRoad = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:road')}`,
  );
  const artistBeatles = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('artist:beatles')}`,
  );
  const boolean = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:road OR artist:beatles')}`,
  );
  assert.deepEqual(
    albumKeys(boolean.albums),
    union(albumKeys(albumRoad.albums), albumKeys(artistBeatles.albums)),
  );

  const searchOnly = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:abbey')}`,
  );
  const genreOnly = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('genre:"Rock"')}`,
  );
  const combined = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('album:abbey genre:"Rock"')}`,
  );
  assert.deepEqual(
    albumKeys(combined.albums),
    intersection(albumKeys(searchOnly.albums), albumKeys(genreOnly.albums)),
  );

  const none = await albums(
    main.server.baseUrl,
    `/api/albums?q=${encodeURIComponent('foo:bar')}`,
  );
  assert.equal(none.albums.length, 0);
});

test('GET /api/albums/:key/cover handles invalid, missing, and present covers', async () => {
  const invalid = await fetch(`${covers.server.baseUrl}/api/albums/nope/cover`);
  assert.equal(invalid.status, 400);

  const abbey = await findAlbum(covers.server.baseUrl, 'Abbey Road');
  const present = await fetch(
    `${covers.server.baseUrl}/api/albums/${encodeURIComponent(abbey.key)}/cover`,
  );
  assert.equal(present.status, 200);
  assert.equal(present.headers.get('content-type'), 'image/jpeg');
  assert.equal(await present.text(), 'fixture-image');
  assert.match(present.headers.get('cache-control') ?? '', /max-age=86400/);

  const corsica = await findAlbum(covers.server.baseUrl, 'Corsica');
  const before = covers.context.coverCalls.length;
  const missing = await fetch(
    `${covers.server.baseUrl}/api/albums/${encodeURIComponent(corsica.key)}/cover`,
  );
  assert.equal(missing.status, 404);
  assert.equal(covers.context.coverCalls.length, before);
});

test('artwork endpoints list and stream every PDF in the album folder', async () => {
  const invalid = await fetch(
    `${artwork.server.baseUrl}/api/albums/nope/artworks`,
  );
  assert.equal(invalid.status, 400);

  const abbey = await findAlbum(artwork.server.baseUrl, 'Abbey Road');
  const listUrl = `${artwork.server.baseUrl}/api/albums/${encodeURIComponent(abbey.key)}/artworks`;
  const list = await fetch(listUrl);
  assert.equal(list.status, 200);
  assert.match(list.headers.get('content-type') ?? '', /^application\/json/);
  assert.match(list.headers.get('cache-control') ?? '', /max-age=300/);
  assert.deepEqual(await list.json(), {
    pdfs: [
      { name: 'Artwork.pdf', label: 'Artwork' },
      { name: 'Booklet.pdf', label: 'Booklet' },
    ],
  });

  const download = await fetch(
    `${listUrl}/${encodeURIComponent('Booklet.pdf')}`,
    { headers: { Range: 'bytes=0-3' } },
  );
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'application/pdf');
  assert.equal(
    download.headers.get('content-disposition'),
    `inline; filename="Booklet.pdf"; filename*=UTF-8''Booklet.pdf`,
  );
  assert.match(download.headers.get('cache-control') ?? '', /max-age=3600/);
  assert.equal(await download.text(), '%PDF-1.4 fixture booklet');
  assert.deepEqual(artwork.context.artworkRangeCalls, ['bytes=0-3']);
  assert.deepEqual(artwork.context.artworkDownloadCalls, ['Booklet.pdf']);

  // Invalid and traversal-shaped filenames never reach FileStation.
  for (const name of [
    'nope.txt',
    '..%2Fsecret.pdf',
    '..%2F..%2Fetc%2Fpasswd',
    '.pdf',
  ]) {
    const bad = await fetch(`${listUrl}/${name}`);
    assert.equal(bad.status, 400, name);
  }
  assert.deepEqual(artwork.context.artworkDownloadCalls, ['Booklet.pdf']);

  const missing = await fetch(
    `${listUrl}/${encodeURIComponent('Missing.pdf')}`,
  );
  assert.equal(missing.status, 404);

  const kindOfBlue = await findAlbum(artwork.server.baseUrl, 'Kind of Blue');
  const empty = await fetch(
    `${artwork.server.baseUrl}/api/albums/${encodeURIComponent(kindOfBlue.key)}/artworks`,
  );
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { pdfs: [] });

  const unconfigured = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const unavailable = await fetch(
    `${main.server.baseUrl}/api/albums/${encodeURIComponent(unconfigured.key)}/artworks`,
  );
  assert.equal(unavailable.status, 200);
  assert.deepEqual(await unavailable.json(), { pdfs: [] });
});

test('original cover endpoint streams the full-resolution file', async () => {
  const fixture = await runFixture({
    originalCoverImages: new Map([
      [
        'covers/abbey.jpg',
        { body: Buffer.from('full-cover-bytes'), contentType: 'image/jpeg' },
      ],
    ]),
  });
  try {
    const abbey = await findAlbum(fixture.server.baseUrl, 'Abbey Road');
    const url = `${fixture.server.baseUrl}/api/albums/${encodeURIComponent(abbey.key)}/cover/original`;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.equal(await response.text(), 'full-cover-bytes');
    assert.deepEqual(fixture.context.originalCoverCalls, ['covers/abbey.jpg']);

    const kindOfBlue = await findAlbum(fixture.server.baseUrl, 'Kind of Blue');
    const missing = await fetch(
      `${fixture.server.baseUrl}/api/albums/${encodeURIComponent(kindOfBlue.key)}/cover/original`,
    );
    assert.equal(missing.status, 404);
  } finally {
    await closeFixture(fixture);
  }
});

test('box-set root and per-disc artwork use the common parent folder', async () => {
  const extraRows: AlbumRow[] = [
    {
      album: 'Box // Disc 1',
      artist: 'Box Artist',
      year: 2000,
      track_count: 1,
      duration: 120,
      latest: '2024-01-01T00:00:00',
      genres: 'Pop',
      track_artists: ['Box Artist'],
      composers: [],
      comments: [],
      title_track: false,
      cover_path: '/volume1/music/Box/CD1/01.flac',
    },
    {
      album: 'Box // Disc 2',
      artist: 'Box Artist',
      year: 2000,
      track_count: 1,
      duration: 120,
      latest: '2024-01-01T00:00:00',
      genres: 'Pop',
      track_artists: ['Box Artist'],
      composers: [],
      comments: [],
      title_track: false,
      cover_path: '/volume1/music/Box/CD2/01.flac',
    },
  ];
  const boxTrack = (
    id: number,
    title: string,
    sourceAlbum: string,
    path: string,
    disc: number,
  ): TrackRow => ({
    id,
    title,
    artist: 'Box Artist',
    album_artist: 'Box Artist',
    composer: null,
    source_album: sourceAlbum,
    genre: 'Pop',
    year: 2000,
    track: 1,
    disc,
    duration: 120,
    bitrate: 320000,
    frequency: 44100,
    format: 'flac',
    path,
  });
  const fixture = await runFixture({
    extraRows,
    extraTracks: new Map([
      [
        'Box\u0000Box Artist',
        [
          boxTrack(9001, 'Disc One', 'Box // Disc 1', '/volume1/music/Box/CD1/01.flac', 1),
          boxTrack(9002, 'Disc Two', 'Box // Disc 2', '/volume1/music/Box/CD2/01.flac', 2),
        ],
      ],
    ]),
    originalCoverImages: new Map([
      [
        '/volume1/music/Box',
        { body: Buffer.from('root-cover'), contentType: 'image/jpeg' },
      ],
      [
        // Same bytes as the root cover: its thumbnail must be omitted.
        '/volume1/music/Box/CD1',
        { body: Buffer.from('root-cover'), contentType: 'image/jpeg' },
      ],
      [
        '/volume1/music/Box/CD2',
        { body: Buffer.from('disc-2-cover'), contentType: 'image/jpeg' },
      ],
    ]),
    artworkFiles: new Map<string, Map<string, Buffer>>([
      [
        '/volume1/music/Box',
        new Map<string, Buffer>([
          ['Artwork.pdf', Buffer.from('%PDF-root')],
          ['CD2/Booklet.pdf', Buffer.from('%PDF-cd2')],
          ['CD2/Scans/Notes.pdf', Buffer.from('%PDF-notes')],
        ]),
      ],
    ]),
  });
  try {
    const box = await findAlbum(fixture.server.baseUrl, 'Box');
    const base = `${fixture.server.baseUrl}/api/albums/${encodeURIComponent(box.key)}`;

    const rootCover = await fetch(`${base}/cover`);
    assert.equal(rootCover.status, 200);
    assert.equal(rootCover.headers.get('content-type'), 'image/jpeg');
    assert.equal(await rootCover.text(), 'root-cover');
    assert.equal(fixture.context.coverCalls.length, 0);
    assert.equal(fixture.context.originalCoverCalls[0], '/volume1/music/Box');

    const rootOriginal = await fetch(`${base}/cover/original`);
    assert.equal(rootOriginal.status, 200);
    assert.equal(await rootOriginal.text(), 'root-cover');

    const tracks = await json<TracksResponse>(
      fixture.server.baseUrl,
      `/api/albums/${encodeURIComponent(box.key)}/tracks`,
    );
    assert.equal(tracks.response.status, 200);
    const one = tracks.body.tracks.find((track) => track.title === 'Disc One');
    const two = tracks.body.tracks.find((track) => track.title === 'Disc Two');
    assert.ok(one?.discCoverKey);
    assert.ok(two?.discCoverKey);
    assert.notEqual(one?.discCoverKey, two?.discCoverKey);

    const discTwoCover = await fetch(
      `${base}/cover?disc=${encodeURIComponent(two.discCoverKey)}`,
    );
    assert.equal(discTwoCover.status, 200);
    assert.equal(await discTwoCover.text(), 'disc-2-cover');

    const discTwoOriginal = await fetch(
      `${base}/cover/original?disc=${encodeURIComponent(two.discCoverKey)}`,
    );
    assert.equal(discTwoOriginal.status, 200);
    assert.equal(await discTwoOriginal.text(), 'disc-2-cover');

    // CD1 has a cover file, but it is identical to the album cover.
    const discOneCover = await fetch(
      `${base}/cover?disc=${encodeURIComponent(one.discCoverKey)}`,
    );
    assert.equal(discOneCover.status, 404);
    const unknownDisc = await fetch(`${base}/cover?disc=unknown`);
    assert.equal(unknownDisc.status, 404);
    const emptyDisc = await fetch(`${base}/cover?disc=`);
    assert.equal(emptyDisc.status, 400);

    const list = await fetch(`${base}/artworks`);
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), {
      pdfs: [
        { name: 'Artwork.pdf', label: 'Artwork' },
        { name: 'CD2/Booklet.pdf', label: 'CD2 — Booklet' },
        { name: 'CD2/Scans/Notes.pdf', label: 'CD2/Scans — Notes' },
      ],
    });

    const download = await fetch(
      `${base}/artworks/${encodeURIComponent('CD2/Booklet.pdf')}`,
    );
    assert.equal(download.status, 200);
    assert.equal(await download.text(), '%PDF-cd2');
    assert.match(
      download.headers.get('content-disposition') ?? '',
      /filename="Booklet\.pdf"/,
    );
  } finally {
    await closeFixture(fixture);
  }
});

test('single-folder multi-disc albums omit disc cover keys', async () => {
  const extraRows: AlbumRow[] = [
    {
      album: 'Single Folder',
      artist: 'Folder Artist',
      year: 2020,
      track_count: 2,
      duration: 240,
      latest: '2024-01-01T00:00:00',
      genres: 'Pop',
      track_artists: ['Folder Artist'],
      composers: [],
      comments: [],
      title_track: false,
      cover_path: '/volume1/music/Single Folder/1-01.flac',
    },
  ];
  const extraTracks = new Map<string, TrackRow[]>([
    [
      'Single Folder\u0000Folder Artist',
      [
        {
          id: 9101,
          title: 'Disc One',
          artist: 'Folder Artist',
          album_artist: 'Folder Artist',
          composer: null,
          source_album: 'Single Folder',
          genre: 'Pop',
          year: 2020,
          track: 1,
          disc: 1,
          duration: 120,
          bitrate: 320000,
          frequency: 44100,
          format: 'flac',
          path: '/volume1/music/Single Folder/1-01.flac',
        },
        {
          id: 9102,
          title: 'Disc Two',
          artist: 'Folder Artist',
          album_artist: 'Folder Artist',
          composer: null,
          source_album: 'Single Folder',
          genre: 'Pop',
          year: 2020,
          track: 1,
          disc: 2,
          duration: 120,
          bitrate: 320000,
          frequency: 44100,
          format: 'flac',
          path: '/volume1/music/Single Folder/2-01.flac',
        },
      ],
    ],
  ]);
  const fixture = await runFixture({ extraRows, extraTracks });
  try {
    const album = await findAlbum(fixture.server.baseUrl, 'Single Folder');
    const tracks = await json<TracksResponse>(
      fixture.server.baseUrl,
      `/api/albums/${encodeURIComponent(album.key)}/tracks`,
    );
    assert.equal(tracks.body.tracks.length, 2);
    assert.ok(tracks.body.tracks.every((track) => track.discCoverKey === null));
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /api/albums/:key/tracks returns merged tracks and composer metadata', async () => {
  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const { response, body } = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(abbey.key)}/tracks`,
  );
  assert.equal(response.status, 200);
  assert.equal('sourceAlbums' in body, false);
  assert.ok(body.tracks.length > 0);
  const guitar = body.tracks.find(
    (track) => track.title === 'While My Guitar Gently Weeps',
  );
  assert.equal(guitar?.artist, 'The Beatles feat. Eric Clapton');
  assert.deepEqual(guitar?.artists, ['The Beatles', 'Eric Clapton']);
  assert.equal(guitar?.composer, 'George Harrison');
  assert.deepEqual(guitar?.composers, ['George Harrison']);
  assert.equal(guitar?.sourceLabel, null);
  const bonusTrack = body.tracks.find(
    (track) => track.title === 'Come Together (Take 1)',
  );
  assert.equal(bonusTrack?.sourceLabel, 'Bonus Tracks');
  assert.ok(body.tracks.every((track) => !('sourceAlbum' in track)));
  assert.equal(
    body.tracks.find((track) => track.title === "Maxwell's Silver Hammer")
      ?.playable,
    false,
  );
  assert.ok(
    body.tracks
      .filter((track) => track.title !== "Maxwell's Silver Hammer")
      .every((track) => track.playable),
  );
  assert.ok(body.tracks.every((track) => track.matches === true));

  // `album:` is per-track for the album-dialog filter: a raw source title
  // narrows matching to the tracks from that disc/source.
  const bonusFiltered = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(abbey.key)}/tracks?q=${encodeURIComponent(
      'album:"bonus tracks"',
    )}`,
  );
  assert.equal(bonusFiltered.response.status, 200);
  assert.deepEqual(
    bonusFiltered.body.tracks
      .filter((track) => track.matches)
      .map((track) => track.title),
    ['Come Together (Take 1)'],
  );
  assert.ok(bonusFiltered.body.tracks.some((track) => !track.matches));

  const filtered = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(abbey.key)}/tracks?q=${encodeURIComponent(
      'composer:"George Harrison"',
    )}`,
  );
  assert.equal(filtered.response.status, 200);
  assert.equal(filtered.body.tracks.length, body.tracks.length);
  const matched = filtered.body.tracks.filter((track) => track.matches);
  const unmatched = filtered.body.tracks.filter((track) => !track.matches);
  assert.ok(matched.length > 0);
  assert.ok(unmatched.length > 0);
  assert.ok(
    matched.every((track) => track.composer?.includes('George Harrison')),
  );

  const putumayo = await findAlbum(
    main.server.baseUrl,
    'Putumayo - Family Gathering',
  );
  const putumayoTracks = await json<TracksResponse>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(putumayo.key)}/tracks`,
  );
  const icelandic = putumayoTracks.body.tracks.find(
    (track) => track.title === 'Icelandic Track',
  );
  assert.deepEqual(icelandic?.genres, ['Folk']);
  assert.deepEqual(icelandic?.regions, ['Iceland']);
  const nordic = putumayoTracks.body.tracks.find(
    (track) => track.title === 'Nordic Track',
  );
  assert.deepEqual(nordic?.genres, ['Folk']);
  assert.deepEqual(nordic?.regions, ['Denmark']);
  const other = putumayoTracks.body.tracks.find(
    (track) => track.title === 'Other Track',
  );
  assert.deepEqual(other?.genres, ['Folk']);
  assert.deepEqual(other?.regions, []);

  const invalid = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/albums/nope/tracks',
  );
  assert.equal(invalid.response.status, 400);

  const corsica = await findAlbum(main.server.baseUrl, 'Corsica');
  const missing = await json<{ error: string }>(
    main.server.baseUrl,
    `/api/albums/${encodeURIComponent(corsica.key)}/tracks`,
  );
  assert.equal(missing.response.status, 404);
});

test('GET /play/:key handles invalid keys, sign-in, and playback handoff', async () => {
  const invalid = await fetch(`${main.server.baseUrl}/play/nope`, {
    redirect: 'manual',
  });
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /Invalid album link/);

  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const signedOut = await fetch(
    `${main.server.baseUrl}/play/${encodeURIComponent(abbey.key)}`,
    { redirect: 'manual' },
  );
  assert.equal(signedOut.status, 303);
  assert.equal(
    signedOut.headers.get('location'),
    `/?login=1&play=${encodeURIComponent(abbey.key)}`,
  );

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);
  const played = await fetch(
    `${main.server.baseUrl}/play/${encodeURIComponent(abbey.key)}`,
    { redirect: 'manual', headers: { Cookie: cookie } },
  );
  assert.equal(played.status, 303);
  assert.equal(
    played.headers.get('location'),
    'https://audio.example/?launchApp=SYNO.SDS.AudioStation.Application',
  );
  assert.ok(
    main.context.playbackCalls.some(
      (call) => call.album === 'Abbey Road' && call.artist === 'The Beatles',
    ),
  );

  const filteredQuery = 'composer:"George Harrison"';
  const filteredRedirect = await fetch(
    `${main.server.baseUrl}/play/${encodeURIComponent(abbey.key)}?q=${encodeURIComponent(filteredQuery)}`,
    { redirect: 'manual' },
  );
  assert.equal(filteredRedirect.status, 303);
  assert.match(
    filteredRedirect.headers.get('location') ?? '',
    /playQuery=composer%3A%22George\+Harrison%22/,
  );

  const filteredPlay = await fetch(
    `${main.server.baseUrl}/play/${encodeURIComponent(abbey.key)}?q=${encodeURIComponent(filteredQuery)}`,
    { redirect: 'manual', headers: { Cookie: cookie } },
  );
  assert.equal(filteredPlay.status, 303);
  assert.equal(
    main.context.playbackQueries.at(-1),
    filteredQuery,
  );
});

test('GET /play/track/:id queues a single track', async () => {
  const invalid = await fetch(`${main.server.baseUrl}/play/track/nope`, {
    redirect: 'manual',
  });
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /Invalid track link/);

  const signedOut = await fetch(`${main.server.baseUrl}/play/track/1`, {
    redirect: 'manual',
  });
  assert.equal(signedOut.status, 303);
  assert.equal(
    signedOut.headers.get('location'),
    '/?login=1&playTrack=1',
  );

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);
  const played = await fetch(`${main.server.baseUrl}/play/track/1`, {
    redirect: 'manual',
    headers: { Cookie: cookie },
  });
  assert.equal(played.status, 303);
  assert.equal(
    played.headers.get('location'),
    'https://audio.example/?launchApp=SYNO.SDS.AudioStation.Application',
  );
  assert.ok(main.context.trackPlaybackCalls.includes(1));
});

test('Audio Station links are off by default and can be enabled', async () => {
  const fixture = await runFixture();
  try {
    const status = await json<{
      playbackEnabled: boolean;
      audioStationLinkEnabled: boolean;
    }>(fixture.server.baseUrl, '/api/status');
    assert.equal(status.body.playbackEnabled, true);
    assert.equal(status.body.audioStationLinkEnabled, false);

    const abbey = await findAlbum(fixture.server.baseUrl, 'Abbey Road');
    const albumLink = await fetch(
      `${fixture.server.baseUrl}/play/${encodeURIComponent(abbey.key)}`,
      { redirect: 'manual' },
    );
    assert.equal(albumLink.status, 503);
    const albumBody = await albumLink.text();
    assert.match(albumBody, /Playback unavailable/);
    assert.match(albumBody, /Audio Station links are disabled/);

    const trackLink = await fetch(
      `${fixture.server.baseUrl}/play/track/1`,
      { redirect: 'manual' },
    );
    assert.equal(trackLink.status, 503);
    assert.match(await trackLink.text(), /Audio Station links are disabled/);
  } finally {
    await closeFixture(fixture);
  }
});

test('GET /play/:key reports playback failures and unavailable playback', async () => {
  const failing = await runFixture({
    playbackError: new Error('queue full'),
    audioStationLinkEnabled: true,
  });
  try {
    const login = await json(
      failing.server.baseUrl,
      '/api/session/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'secret' }),
      },
    );
    const cookie = cookieFrom(login.response);
    assert.ok(cookie);
    const abbey = await findAlbum(failing.server.baseUrl, 'Abbey Road');
    const response = await fetch(
      `${failing.server.baseUrl}/play/${encodeURIComponent(abbey.key)}`,
      { redirect: 'manual', headers: { Cookie: cookie } },
    );
    assert.equal(response.status, 502);
    assert.match(await response.text(), /Could not start playback/);
  } finally {
    await closeFixture(failing);
  }

  const unavailable = await runFixture({ playbackUrl: null });
  try {
    const abbey = await findAlbum(unavailable.server.baseUrl, 'Abbey Road');
    const response = await fetch(
      `${unavailable.server.baseUrl}/play/${encodeURIComponent(abbey.key)}`,
      { redirect: 'manual' },
    );
    assert.equal(response.status, 503);
    assert.match(await response.text(), /Playback unavailable/);
  } finally {
    await closeFixture(unavailable);
  }
});

test('unavailable libraries return 503 for album and facet endpoints', async () => {
  const fixture = await runFixture({ ready: false });
  try {
    const status = await json<{ ready: boolean }>(
      fixture.server.baseUrl,
      '/api/status',
    );
    assert.equal(status.body.ready, false);
    for (const path of [
      '/api/genres',
      '/api/albums',
      '/api/tracks',
      '/api/albums/any-key',
    ]) {
      const response = await fetch(`${fixture.server.baseUrl}${path}`);
      assert.equal(response.status, 503);
      assert.match(
        ((await response.json()) as { error: string }).error,
        /unavailable|still being built/i,
      );
    }
  } finally {
    await closeFixture(fixture);
  }
});

test('unknown API routes return JSON 404 and static files are served', async () => {
  const unknown = await json<{ error: string }>(
    main.server.baseUrl,
    '/api/does-not-exist',
  );
  assert.equal(unknown.response.status, 404);
  assert.equal(unknown.body.error, 'Not found');

  const root = await fetch(`${main.server.baseUrl}/`);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await root.text(), /Happy Trails/);
});

test('unknown non-API paths return the trail-ends page', async () => {
  for (const path of ['/kofta', '/kofta/with/more']) {
    const response = await fetch(`${main.server.baseUrl}${path}`);
    assert.equal(response.status, 404, path);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    const html = await response.text();
    assert.match(html, /Page not found/);
    assert.match(html, /src="\/trail-ends\.webp"/);
  }
});

test('entity routes serve the app shell and reject malformed keys', async () => {
  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const albumPage = await fetch(
    `${main.server.baseUrl}/album/${encodeURIComponent(abbey.key)}`,
  );
  assert.equal(albumPage.status, 200);
  assert.equal(albumPage.headers.get('cache-control'), 'no-cache');
  assert.match(albumPage.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await albumPage.text(), /Happy Trails/);

  const playlistKey = encodePlaylistKey('playlist_shared_normal/boogie');
  const playlistPage = await fetch(
    `${main.server.baseUrl}/playlist/${playlistKey}`,
  );
  assert.equal(playlistPage.status, 200);
  assert.match(playlistPage.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await playlistPage.text(), /Happy Trails/);

  for (const path of ['/album/not-a-valid-key', '/playlist/not-a-key']) {
    const response = await fetch(`${main.server.baseUrl}${path}`);
    assert.equal(response.status, 404, path);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await response.text(), /Page not found/);
  }
});

test('album share pages expose Open Graph metadata', async () => {
  const abbey = await findAlbum(main.server.baseUrl, 'Abbey Road');
  const response = await fetch(
    `${main.server.baseUrl}/album/${encodeURIComponent(abbey.key)}`,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-cache');
  const html = await response.text();
  assert.ok(html.includes('<title>Abbey Road — The Beatles — Happy Trails</title>'));
  assert.ok(html.includes('property="og:type" content="music.album"'));
  assert.ok(
    html.includes(
      `property="og:url" content="${main.server.baseUrl}/album/${abbey.key}"`,
    ),
  );
  assert.ok(
    html.includes(
      `property="og:image" content="${main.server.baseUrl}/api/albums/${abbey.key}/cover"`,
    ),
  );
  assert.ok(
    html.includes(
      `rel="canonical" href="${main.server.baseUrl}/album/${abbey.key}"`,
    ),
  );
  assert.ok(html.includes('Album by The Beatles'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
});

test('search share pages canonicalize parameters', async () => {
  const response = await fetch(
    `${main.server.baseUrl}/?q=${encodeURIComponent('album:"abbey road"')}&sort=artist&order=asc&view=tracks&utm_source=feed&login=1`,
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(
    html.includes(
      '<title>album:&quot;abbey road&quot; — Happy Trails</title>',
    ),
  );

  const canonical = `${main.server.baseUrl}/?q=album%3A%22abbey+road%22&sort=artist&order=asc&view=tracks`;
  const escaped = canonical.replace(/&/g, '&amp;');
  assert.ok(html.includes(`rel="canonical" href="${escaped}"`));
  assert.ok(html.includes(`property="og:url" content="${escaped}"`));
  assert.ok(!html.includes('utm_source'));
  assert.ok(!html.includes('login=1'));
});

test('shared playlist share pages use the resolved name', async () => {
  const key = encodePlaylistKey('playlist_shared_normal/boogie');
  const response = await fetch(`${main.server.baseUrl}/playlist/${key}`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('<title>Boogie Nite — Happy Trails</title>'));
  assert.ok(html.includes('property="og:type" content="music.playlist"'));
  assert.ok(
    html.includes(
      `property="og:image" content="${main.server.baseUrl}/share-default.png"`,
    ),
  );
});

test('unresolved shared playlists fall back to a generic card', async () => {
  const key = encodePlaylistKey('playlist_shared_normal/missing');
  const response = await fetch(`${main.server.baseUrl}/playlist/${key}`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('<title>Playlist — Happy Trails</title>'));
  assert.ok(html.includes('property="og:type" content="music.playlist"'));
  assert.ok(!html.includes('missing'));
});

test('personal playlist share pages require the signed-in owner', async () => {
  const key = encodePlaylistKey('playlist_personal_normal/fixme');

  const anonymous = await fetch(`${main.server.baseUrl}/playlist/${key}`);
  assert.equal(anonymous.status, 404);
  assert.match(await anonymous.text(), /Page not found/);

  const login = await json<{ account: string }>(
    main.server.baseUrl,
    '/api/session/login',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'secret' }),
    },
  );
  const cookie = cookieFrom(login.response);
  assert.ok(cookie);

  const response = await fetch(`${main.server.baseUrl}/playlist/${key}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('<title>Playlist — Happy Trails</title>'));
  assert.ok(html.includes('name="robots" content="noindex, nofollow"'));
  assert.ok(!html.includes('property="og:'));
  assert.ok(!html.includes('name="twitter:'));
  assert.ok(!html.includes('FIXME'));
});

test('a well-formed but unknown album key returns 404', async () => {
  const key = Buffer.from(
    JSON.stringify(['No Such Album', 'Nobody']),
  ).toString('base64url');
  const response = await fetch(`${main.server.baseUrl}/album/${key}`);
  assert.equal(response.status, 404);
  const html = await response.text();
  assert.match(html, /Page not found/);
  assert.match(html, /src="\/trail-ends\.webp"/);
  assert.match(html, /name="robots" content="noindex/);

  const image = await fetch(`${main.server.baseUrl}/trail-ends.webp`);
  assert.equal(image.status, 200);
  assert.match(image.headers.get('content-type') ?? '', /image\/webp/);
});

test('album share pages stay generic while the library is not ready', async () => {
  const fixture = await runFixture({ ready: false });
  try {
    const key = Buffer.from(
      JSON.stringify(['Abbey Road', 'The Beatles']),
    ).toString('base64url');
    const response = await fetch(`${fixture.server.baseUrl}/album/${key}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('<title>Album — Happy Trails</title>'));
    assert.ok(html.includes('property="og:url"'));
    assert.ok(html.includes('/share-default.png'));
  } finally {
    await closeFixture(fixture);
  }
});

test('legacy playlist query links redirect to the entity path', async () => {
  const id = 'playlist_shared_normal/boogie';
  const response = await fetch(
    `${main.server.baseUrl}/?view=playlists&playlist=${encodeURIComponent(id)}`,
    { redirect: 'manual' },
  );
  assert.equal(response.status, 301);
  assert.equal(
    response.headers.get('location'),
    `/playlist/${encodePlaylistKey(id)}`,
  );
});

test('PUBLIC_BASE_URL sets absolute card URLs', async () => {
  const fixture = await runFixture({ publicBaseUrl: 'https://share.example' });
  try {
    const abbey = await findAlbum(fixture.server.baseUrl, 'Abbey Road');
    const response = await fetch(
      `${fixture.server.baseUrl}/album/${encodeURIComponent(abbey.key)}`,
    );
    const html = await response.text();
    assert.ok(
      html.includes(
        `property="og:url" content="https://share.example/album/${abbey.key}"`,
      ),
    );
    assert.ok(
      html.includes(
        `property="og:image" content="https://share.example/api/albums/${abbey.key}/cover"`,
      ),
    );
  } finally {
    await closeFixture(fixture);
  }
});
