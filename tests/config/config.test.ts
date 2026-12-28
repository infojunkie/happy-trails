import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  formatOriginTarget,
  parseAlbumAllowlistFile,
  parseAllowedFrontendOrigins,
  parseArtistAllowlistFile,
  parseDsmFrontendUrl,
  parseIgnoreFolders,
  parseIndexDbDir,
  parsePublicBaseUrl,
  parseSeriesAllowlistFile,
  parseSessionStoreFile,
  parseTracksFolders,
  parseTrustProxy,
  resolveDsmFrontendBase,
  trackSeriesForPath,
} from '../../src/server/config.js';

test('a full http(s) frontend URL is used verbatim', () => {
  assert.deepEqual(
    parseDsmFrontendUrl(
      'https://front.example:5001/audio?x=1',
      'https://dsm',
    ),
    {
      url: 'https://front.example:5001/audio?x=1',
      originPort: null,
    },
  );
  assert.deepEqual(
    parseDsmFrontendUrl('  http://front.example/path  ', 'https://dsm'),
    {
      url: 'http://front.example/path',
      originPort: null,
    },
  );
});

test('an empty frontend URL falls back to the DSM URL', () => {
  assert.deepEqual(parseDsmFrontendUrl('', 'https://dsm:5001'), {
    url: 'https://dsm:5001',
    originPort: null,
  });
  assert.deepEqual(parseDsmFrontendUrl('   ', 'https://dsm:5001'), {
    url: 'https://dsm:5001',
    originPort: null,
  });
  assert.deepEqual(parseDsmFrontendUrl(undefined, ''), {
    url: null,
    originPort: null,
  });
});

test('a port-only value uses the allow-listed request origin', () => {
  assert.deepEqual(parseDsmFrontendUrl(':5001', 'https://dsm'), {
    url: null,
    originPort: 5001,
  });
  assert.deepEqual(parseDsmFrontendUrl('  :443  ', 'https://dsm'), {
    url: null,
    originPort: 443,
  });
});

test('path rewriting and invalid values are rejected at startup', () => {
  for (const value of [
    '/',
    '/audio',
    '/audio:5001',
    'audio/nested',
    '$ORIGIN:0',
    ':0',
    ':65536',
    ':abc',
    'ftp://front.example',
    'not a url',
    'https://',
  ]) {
    assert.throws(
      () => parseDsmFrontendUrl(value, 'https://dsm'),
      /DSM_FRONTEND_URL must be an http\(s\) URL or ":port"/,
      value,
    );
  }
});

test('allowed frontend origins are exact and normalised', () => {
  assert.deepEqual(parseAllowedFrontendOrigins(undefined), []);
  assert.deepEqual(parseAllowedFrontendOrigins('   '), []);
  assert.deepEqual(
    parseAllowedFrontendOrigins(
      ' https://app.example:8443 , https://app.example/ , https://APP.example:8443 ',
    ),
    ['https://app.example:8443', 'https://app.example'],
  );
  assert.deepEqual(
    parseAllowedFrontendOrigins('http://192.168.1.10:3000'),
    ['http://192.168.1.10:3000'],
  );
});

test('allowed frontend origins reject paths, credentials, and non-http URLs', () => {
  for (const value of [
    'ftp://app.example',
    'https://app.example/path',
    'https://user:pass@app.example',
    'https://app.example?x=1',
    'not a url',
  ]) {
    assert.throws(
      () => parseAllowedFrontendOrigins(value),
      /DSM_FRONTEND_ALLOWED_ORIGINS/,
      value,
    );
  }
});

test('TRUST_PROXY accepts booleans, hop counts, and subnet lists', () => {
  assert.equal(parseTrustProxy(undefined), false);
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.equal(parseTrustProxy('0'), false);
  assert.equal(parseTrustProxy('true'), true);
  assert.equal(parseTrustProxy('on'), true);
  assert.equal(parseTrustProxy('2'), 2);
  assert.equal(parseTrustProxy('loopback'), 'loopback');
  assert.equal(
    parseTrustProxy('10.0.0.0/8, 172.16.0.0/12'),
    '10.0.0.0/8, 172.16.0.0/12',
  );
});

test('formatOriginTarget applies the configured port', () => {
  assert.equal(
    formatOriginTarget('https://app.example:8443', 443),
    'https://app.example/',
  );
  assert.equal(
    formatOriginTarget('https://app.example:3000', 5001),
    'https://app.example:5001/',
  );
  assert.equal(
    formatOriginTarget('https://app.example:3000', null),
    'https://app.example:3000/',
  );
  assert.equal(
    formatOriginTarget('http://app.example', null),
    'http://app.example/',
  );
  assert.equal(formatOriginTarget('not a url', 5001), null);
});

test('resolveDsmFrontendBase selects fixed or origin-based targets', () => {
  assert.equal(
    resolveDsmFrontendBase(
      {
        url: 'https://front.example',
        originPort: null,
      },
      'https://ignored.example:3000',
    ),
    'https://front.example',
  );
  assert.equal(
    resolveDsmFrontendBase(
      {
        url: null,
        originPort: 5001,
      },
      'https://app.example:8443',
    ),
    'https://app.example:5001/',
  );
  assert.equal(
    resolveDsmFrontendBase(
      {
        url: null,
        originPort: null,
      },
      'https://app.example:8443',
    ),
    null,
  );
  assert.equal(
    resolveDsmFrontendBase(
      {
        url: null,
        originPort: 5001,
      },
      null,
    ),
    null,
  );
});

test('SERIES_ALLOWLIST_FILE maps series names to title substrings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happy-trails-series-'));
  const file = path.join(dir, 'series.txt');
  try {
    fs.writeFileSync(
      file,
      '﻿Rock Candy=Rock Candy Edition\r\n\r\n' +
        'Millennium\r\nA = B=title\r\n=only match\r\n',
      'utf8',
    );
    assert.deepEqual(parseSeriesAllowlistFile(file), [
      { name: 'Rock Candy', match: 'Rock Candy Edition' },
      { name: 'Millennium', match: 'Millennium' },
      { name: 'A = B', match: 'title' },
      { name: 'only match', match: 'only match' },
    ]);
    assert.deepEqual(parseSeriesAllowlistFile(undefined), []);
    assert.deepEqual(parseSeriesAllowlistFile('   '), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SERIES_ALLOWLIST_FILE treats a missing file as empty', () => {
  const missing = path.join(
    os.tmpdir(),
    `happy-trails-missing-series-${process.pid}.txt`,
  );
  assert.deepEqual(parseSeriesAllowlistFile(missing), []);
});

test('TRACKS_FOLDERS maps series names to folder prefixes', () => {
  assert.deepEqual(parseTracksFolders(undefined), []);
  assert.deepEqual(parseTracksFolders(''), []);
  assert.deepEqual(parseTracksFolders('   '), []);
  assert.deepEqual(parseTracksFolders('|'), []);
  assert.deepEqual(
    parseTracksFolders(
      ' Covers Collection=/music/covers/ | Random Tracks=/music/random/// | /music/other ',
    ),
    [
      { series: 'Covers Collection', prefix: '/music/covers' },
      { series: 'Random Tracks', prefix: '/music/random' },
      { series: 'other', prefix: '/music/other' },
    ],
  );
});

test('trackSeriesForPath uses the first matching folder prefix', () => {
  const folders = [
    { series: 'Covers Collection', prefix: '/music/covers' },
    { series: 'Nested', prefix: '/music/covers/nested' },
  ];
  assert.deepEqual(
    trackSeriesForPath('/music/covers/x.flac', folders),
    ['Covers Collection'],
  );
  assert.deepEqual(
    trackSeriesForPath('/music/covers/nested/x.flac', folders),
    ['Covers Collection'],
  );
  assert.deepEqual(trackSeriesForPath('/music/elsewhere/x.flac', folders), []);
  assert.deepEqual(trackSeriesForPath(null, folders), []);
});

test('IGNORE_FOLDERS uses the same prefix parsing', () => {
  assert.deepEqual(parseIgnoreFolders(undefined), []);
  assert.deepEqual(parseIgnoreFolders('   '), []);
  assert.deepEqual(
    parseIgnoreFolders(' /music/temp/ | /music/old/// |  '),
    ['/music/temp', '/music/old'],
  );
});

test('INDEX_DB_DIR resolves a directory, a default, and :memory:', () => {
  assert.equal(parseIndexDbDir(':memory:'), null);
  assert.equal(parseIndexDbDir('  :memory:  '), null);
  assert.equal(
    parseIndexDbDir(undefined),
    path.resolve(path.join(os.tmpdir(), 'happy-trails-index')),
  );
  assert.equal(
    parseIndexDbDir('   '),
    path.resolve(path.join(os.tmpdir(), 'happy-trails-index')),
  );
  assert.equal(
    parseIndexDbDir('/var/lib/happy-trails/index'),
    path.resolve('/var/lib/happy-trails/index'),
  );
  assert.equal(parseIndexDbDir('./index'), path.resolve('./index'));
});

test('ARTIST_ALLOWLIST_FILE reads names verbatim, one per line', () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'happy-trails-allowlist-'),
  );
  const file = path.join(dir, 'artists.txt');
  try {
    fs.writeFileSync(
      file,
      '﻿Simon & Garfunkel\r\n\r\n  ' +
        "Gichy Dan's Beachwood # 9  \r\n" +
        'Tyler, The Creator | Band\r\n',
      'utf8',
    );
    assert.deepEqual(parseArtistAllowlistFile(file), [
      'Simon & Garfunkel',
      "Gichy Dan's Beachwood # 9",
      'Tyler, The Creator | Band',
    ]);
    assert.deepEqual(parseArtistAllowlistFile(''), []);
    assert.deepEqual(parseArtistAllowlistFile(undefined), []);
    assert.deepEqual(parseArtistAllowlistFile('   '), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ARTIST_ALLOWLIST_FILE treats a missing file as empty', () => {
  const missing = path.join(
    os.tmpdir(),
    `happy-trails-missing-${process.pid}.txt`,
  );
  assert.deepEqual(parseArtistAllowlistFile(missing), []);
});

test('ALBUM_ALLOWLIST_FILE reads literal album titles one per line', () => {
  const dir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'happy-trails-album-allowlist-'),
  );
  const file = path.join(dir, 'albums.txt');
  try {
    fs.writeFileSync(
      file,
      '\uFEFFVerve Remixed // The Hits\r\n\r\n  Album // Bonus  \r\n',
      'utf8',
    );
    assert.deepEqual(parseAlbumAllowlistFile(file), [
      'Verve Remixed // The Hits',
      'Album // Bonus',
    ]);
    assert.deepEqual(parseAlbumAllowlistFile(''), []);
    assert.deepEqual(parseAlbumAllowlistFile(undefined), []);
    assert.deepEqual(parseAlbumAllowlistFile('   '), []);
    assert.deepEqual(parseAlbumAllowlistFile(path.join(dir, 'missing.txt')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PUBLIC_BASE_URL accepts origins and rejects paths or credentials', () => {
  assert.equal(parsePublicBaseUrl(undefined), null);
  assert.equal(parsePublicBaseUrl(''), null);
  assert.equal(parsePublicBaseUrl('   '), null);
  assert.equal(
    parsePublicBaseUrl('https://share.example'),
    'https://share.example',
  );
  assert.equal(
    parsePublicBaseUrl('https://share.example:8443/'),
    'https://share.example:8443',
  );
  assert.equal(
    parsePublicBaseUrl('http://localhost:3000'),
    'http://localhost:3000',
  );

  assert.throws(() => parsePublicBaseUrl('https://share.example/base'));
  assert.throws(() => parsePublicBaseUrl('https://share.example/?x=1'));
  assert.throws(() => parsePublicBaseUrl('https://user:pass@share.example'));
  assert.throws(() => parsePublicBaseUrl('ftp://share.example'));
  assert.throws(() => parsePublicBaseUrl('not a url'));
});

test('SESSION_STORE_FILE resolves explicit, derived, and :memory: paths', () => {
  assert.equal(parseSessionStoreFile(' :memory: ', '/var/data/index'), null);
  assert.equal(parseSessionStoreFile('', null), null);
  assert.equal(
    parseSessionStoreFile('', '/var/data/index'),
    path.join('/var/data/index', 'happy-trails-sessions.json'),
  );
  assert.equal(
    parseSessionStoreFile('/tmp/ht-sessions.json', '/var/data/index'),
    path.resolve('/tmp/ht-sessions.json'),
  );
});
