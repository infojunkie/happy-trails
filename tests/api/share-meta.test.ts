import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildShareHead,
  canonicalSearchUrl,
  renderShareHtml,
  type ShareMeta,
} from '../../src/server/shareMeta.js';

const baseHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta
      name="description"
      content="Browse the music library by album, filtered by genre."
    />
    <title>Happy Trails</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body></body>
</html>`;

function meta(overrides: Partial<ShareMeta> = {}): ShareMeta {
  return {
    title: 'Abbey Road — The Beatles',
    description: 'Album by The Beatles · 1969 · 17 tracks · Rock',
    canonicalUrl: 'https://share.example/album/abc',
    type: 'music.album',
    image: {
      url: 'https://share.example/api/albums/abc/cover',
      alt: 'Abbey Road cover',
    },
    ...overrides,
  };
}

test('share heads escape every inserted value', () => {
  const head = buildShareHead(
    meta({
      title: '<Album> "&"',
      description: "O'Reilly & sons",
      canonicalUrl: 'https://share.example/a?b=1&c=2',
      image: { url: 'https://share.example/i.png?x=1&y=2' },
    }),
  );

  assert.ok(head.includes('<title>&lt;Album&gt; &quot;&amp;&quot;</title>'));
  assert.ok(head.includes('content="O&#39;Reilly &amp; sons"'));
  assert.ok(head.includes('href="https://share.example/a?b=1&amp;c=2"'));
  assert.ok(
    head.includes('content="https://share.example/i.png?x=1&amp;y=2"'),
  );
});

test('rendering replaces the shell defaults instead of duplicating them', () => {
  const html = renderShareHtml(baseHtml, meta());

  assert.equal(html.match(/<title>/g)?.length, 1);
  assert.equal(html.match(/name="description"/g)?.length, 1);
  assert.ok(html.includes('<title>Abbey Road — The Beatles</title>'));
  assert.ok(html.includes('name="description" content="Album by The Beatles'));
  assert.ok(html.includes('property="og:type" content="music.album"'));
  assert.ok(html.includes('property="og:url" content="https://share.example/album/abc"'));
  assert.ok(html.includes('rel="canonical" href="https://share.example/album/abc"'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('property="og:image:alt" content="Abbey Road cover"'));
  assert.ok(!html.includes('Browse the music library by album'));
});

test('suppressed social metadata keeps the card bare and unindexed', () => {
  const html = renderShareHtml(
    baseHtml,
    meta({
      title: 'Playlist — Happy Trails',
      canonicalUrl: 'https://share.example/playlist/xyz',
      type: 'music.playlist',
      image: undefined,
      noindex: true,
      suppressSocial: true,
    }),
  );

  assert.ok(html.includes('name="robots" content="noindex, nofollow"'));
  assert.ok(html.includes('<title>Playlist — Happy Trails</title>'));
  assert.ok(html.includes('rel="canonical" href="https://share.example/playlist/xyz"'));
  assert.ok(!html.includes('property="og:'));
  assert.ok(!html.includes('name="twitter:'));
});

test('titles and descriptions truncate instead of growing without bound', () => {
  const head = buildShareHead(
    meta({
      title: 'word '.repeat(80),
      description: 'word '.repeat(80),
    }),
  );
  assert.ok(head.includes('…'));
});

test('canonical search URLs keep known parameters and drop transient ones', () => {
  const params = new URLSearchParams(
    'q=Jazz&sort=random&seed=42&order=asc&view=playlists&playlist=playlist_shared_normal/x&layout=map&utm_source=feed&login=1',
  );
  assert.equal(
    canonicalSearchUrl('https://share.example/', params),
    'https://share.example/?q=Jazz&sort=random&seed=42&view=playlists&playlist=playlist_shared_normal%2Fx&layout=map',
  );
});

test('canonical search URLs omit defaults and invalid values', () => {
  const params = new URLSearchParams(
    'sort=added&order=desc&view=albums&layout=grid&seed=not-a-number',
  );
  assert.equal(canonicalSearchUrl('https://share.example', params), 'https://share.example/');

  const invalid = new URLSearchParams('sort=bogus&order=sideways&view=nope&layout=flat');
  assert.equal(canonicalSearchUrl('https://share.example', invalid), 'https://share.example/');

  const empty = new URLSearchParams('q=%20%20');
  assert.equal(canonicalSearchUrl('https://share.example', empty), 'https://share.example/');
});
