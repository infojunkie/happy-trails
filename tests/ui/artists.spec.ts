import { test, expect, type Page } from '@playwright/test';
import { expectSummaryFor } from './helpers.js';

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

test('Artists tab stays available for single-artist and empty results', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('album:"kind of blue"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();

  // A direct Artists URL with one artist stays in Artists mode.
  await page.goto(
    `/?q=${encodeURIComponent('album:"kind of blue"')}&view=artists`,
  );
  await expect(page.locator('#mode-artists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#artists-view .artist-card')).toHaveCount(1);
  await expect(page.locator('#artists-view .album-title')).toHaveText([
    'Miles Davis',
  ]);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 1 of 1 artists',
  );

  // An empty Artists result keeps the view and shows the empty state.
  await page.goto(
    `/?q=${encodeURIComponent('album:"not in the library"')}&view=artists`,
  );
  await expect(page.locator('#mode-artists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('#empty-state')).toContainText('No artists found');
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 0 of 0 artists',
  );
  await expect(page.locator('#mode-artists')).toBeVisible();

  // The tab stays visible in Tracks, Playlists, and Pins too.
  await page.goto(`/?q=${encodeURIComponent('album:"songhai"')}&view=tracks`);
  await expect(page.locator('.track-result').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();
  await page.goto('/?view=playlists');
  await expect(page.locator('.playlist-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();
  await page.goto(
    `/?q=${encodeURIComponent('album:"kind of blue"')}&view=playlists`,
  );
  await expect(page.locator('.playlist-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();
});

test('Artists tab in Playlists and Pins opens the current search results', async ({
  page,
}) => {
  const query = 'album:"songhai"';

  await page.goto(`/?q=${encodeURIComponent(query)}&view=playlists`);
  await expect(page.locator('.playlist-card').first()).toBeVisible();
  await expect(page.locator('#mode-artists')).toBeVisible();
  await page.locator('#mode-artists').click();
  await expect(page).toHaveURL(/view=artists/);
  await expect(page.locator('#artists-view .artist-card')).toHaveCount(3);
  await expect(page.locator('#search')).toHaveValue(query);
  await expect(page.locator('#mode-artists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await signIn(page);
  await page.goto(`/?q=${encodeURIComponent(query)}&view=pins`);
  // The current query filters Pins (no fixture pin targets the Songhai album).
  await expect(page.locator('.pin-card')).toHaveCount(0);
  await expect(page.locator('#result-summary')).toHaveText('Showing 0 of 3 pins');
  await expect(page.locator('#mode-artists')).toBeVisible();
  await page.locator('#mode-artists').click();
  await expect(page).toHaveURL(/view=artists/);
  await expect(page.locator('#artists-view .artist-card')).toHaveCount(3);
  await expect(page.locator('#search')).toHaveValue(query);
  await expect(page.locator('#mode-artists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('Artists view aggregates cards and appends the artist query', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"songhai"')}`);
  await expect(page.locator('#mode-artists')).toBeVisible();
  await page.locator('#mode-artists').click();
  await expect(page).toHaveURL(/view=artists/);

  const cards = page.locator('#artists-view .artist-card');
  await expect(cards).toHaveCount(3);
  await expect(page.locator('#artists-view .album-title')).toHaveText([
    'Danny Thompson',
    'Ketama',
    'Toumani Diabaté',
  ]);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 3 of 3 artists',
  );
  const ketama = cards.filter({ hasText: 'Ketama' }).first();
  await expect(ketama.locator('.album-meta')).toHaveText(
    '1 album · 7 tracks',
  );

  await ketama.locator('.album-open').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search')).toHaveValue(
    '(album:"songhai") AND artist:"Ketama"',
  );
  await expectSummaryFor(page, {
    q: '(album:"songhai") AND artist:"Ketama"',
  });
});

test('artist Play queues the current search combined with the artist', async ({
  page,
}) => {
  await signIn(page);
  const requests: URL[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/playback/tracks')) {
      requests.push(new URL(request.url()));
    }
  });

  await page.goto(`/?q=${encodeURIComponent('album:"songhai"')}&view=artists`);
  const ketama = page
    .locator('#artists-view .artist-card', { hasText: 'Ketama' })
    .first();
  await expect(ketama).toBeVisible();
  await ketama.locator('.album-play').click();

  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('7');
  await expect(page.locator('#toast')).toHaveText('Playing artist “Ketama”');
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  const request = requests[0];
  expect(request?.searchParams.get('mode')).toBe('albums');
  expect(request?.searchParams.get('q')).toBe(
    '(album:"songhai") AND artist:"Ketama"',
  );
});
