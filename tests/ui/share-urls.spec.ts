import { expect, test, type Page } from '@playwright/test';
import { submitSearch } from './helpers.js';

const ALBUM_KEY_PREFIX = '/album/';

function playlistKey(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

function albumKeyFromUrl(page: Page): string {
  const url = new URL(page.url());
  expect(url.pathname.startsWith(ALBUM_KEY_PREFIX)).toBe(true);
  return decodeURIComponent(url.pathname.slice(ALBUM_KEY_PREFIX.length));
}

async function openAbbeyRoad(page: Page): Promise<void> {
  await page
    .locator('.album-title', { hasText: /^Abbey Road$/ })
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');
}

test('opening an album moves the search into an entity path', async ({
  page,
}) => {
  await page.goto('/');
  await submitSearch(page, 'album:"abbey road"');
  await openAbbeyRoad(page);

  const albumUrl = new URL(page.url());
  expect(albumUrl.pathname).toMatch(/^\/album\/[A-Za-z0-9_-]+$/);
  expect(albumUrl.searchParams.get('q')).toBe('album:"abbey road"');

  // Back returns to the search; Forward reopens the album.
  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('album:"abbey road"');
  expect(new URL(page.url()).pathname).toBe('/');

  await page.goForward();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');
});

test('closing an album dialog keeps the underlying results and scroll position', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 640 });
  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result')).toHaveCount(48);

  const trackListRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/tracks') trackListRequests.push(request.url());
  });

  await page.evaluate(() => window.scrollTo(0, 1200));
  const scrollBeforeOpen = await page.evaluate(() => window.scrollY);
  expect(scrollBeforeOpen).toBeGreaterThan(0);

  await page.locator('.track-result-title').nth(12).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).not.toBeEmpty();
  const scrollWhileOpen = await page.evaluate(() => window.scrollY);
  expect(scrollWhileOpen).toBeGreaterThan(0);

  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveURL('/?view=tracks');

  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBe(scrollWhileOpen);
  await page.waitForTimeout(150);
  expect(trackListRequests).toEqual([]);
});

test('a shared album URL opens the dialog and survives a reload', async ({
  page,
}) => {
  await page.goto('/');
  await openAbbeyRoad(page);
  const key = albumKeyFromUrl(page);
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  // The close handler consumes the album entry with an async history.back().
  await expect(page).toHaveURL('/');

  await page.goto(`/album/${encodeURIComponent(key)}`);
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');

  await page.reload();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('.dialog-title')).toHaveText('Abbey Road');

  // Closing a directly loaded album replaces the entry instead of leaving
  // the app.
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveURL('/');
});

test('a missing album URL returns a 404 page', async ({ page }) => {
  const key = Buffer.from(JSON.stringify(['No Such Album', 'Nobody'])).toString(
    'base64url',
  );
  const response = await page.goto(`/album/${key}`);

  expect(response?.status()).toBe(404);
  await expect(page.locator('h1')).toHaveText('Page not found');
  await expect(page.locator('a[href="/"]')).toBeVisible();
});

test('playlists get a canonical entity path', async ({ page }) => {
  const id = 'playlist_shared_normal/boogie';
  const key = playlistKey(id);

  await page.goto('/?view=playlists');
  await page
    .locator('.playlist-card')
    .filter({ has: page.locator('.playlist-card-name', { hasText: 'Boogie Nite' }) })
    .locator('.playlist-open')
    .click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page).toHaveURL(`/playlist/${key}`);

  await page.reload();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page.locator('.playlist-title')).toHaveText('Boogie Nite');

  await page.locator('.playlist-back').click();
  await expect(page.locator('.playlist-hero')).toBeHidden();
  await expect(page).toHaveURL('/?view=playlists');
});

test('legacy playlist query links canonicalize to the path', async ({
  page,
}) => {
  const id = 'playlist_shared_normal/boogie';
  await page.goto(
    `/?view=playlists&playlist=${encodeURIComponent(id)}`,
  );

  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page).toHaveURL(`/playlist/${playlistKey(id)}`);
});

test('search URLs stay on the root path', async ({ page }) => {
  await page.goto('/');
  await submitSearch(page, 'genre:"Jazz"');

  const url = new URL(page.url());
  expect(url.pathname).toBe('/');
  expect(url.searchParams.get('q')).toBe('genre:"Jazz"');
});
