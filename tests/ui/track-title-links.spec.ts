import { test, expect, type Page } from '@playwright/test';

async function expectSearchQuery(page: Page, query: string): Promise<void> {
  await expect(page.locator('#search')).toHaveValue(query);
  await expect
    .poll(() => page.evaluate(() => new URLSearchParams(location.search).get('q')))
    .toBe(query);
}

test('Tracks result title runs a track:= query instead of opening the album', async ({
  page,
}) => {
  await page.goto(
    `/?view=tracks&q=${encodeURIComponent('track:"so what"')}`,
  );
  await expect(page.locator('.track-result-title')).toHaveText('So What');

  await page.locator('.track-result-title .track-title-link').click();

  await expect(page.locator('#album-dialog')).toBeHidden();
  await expectSearchQuery(page, 'track:="So What"');
  await expect(page.locator('.track-result-title')).toHaveText('So What');
  await expect(page).toHaveTitle('track:="So What" — Happy Trails');
});

test('album dialog track title drops its bracket suffix and searches', async ({
  page,
}) => {
  await page.route(/\/api\/albums\/[^/]+\/tracks(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as {
      tracks: Array<Record<string, unknown>>;
    };
    json.tracks = json.tracks.map((track) =>
      track.title === 'Something'
        ? { ...track, title: 'Something [Remastered 2009]' }
        : track,
    );
    await route.fulfill({ response, json });
  });

  await page.goto('/');
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  const title = page
    .locator('#album-dialog .track-title')
    .filter({ hasText: 'Something [Remastered 2009]' });
  await expect(title).toBeVisible();

  await title.locator('.track-title-link').click();

  await expect(page.locator('#album-dialog')).toBeHidden();
  await expectSearchQuery(page, 'track:="Something"');
  await expect(page).toHaveTitle('track:="Something" — Happy Trails');
});

test('track title separators and parentheses split clickable parts', async ({
  page,
}) => {
  await page.route(/\/api\/albums\/[^/]+\/tracks(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as {
      tracks: Array<Record<string, unknown>>;
    };
    json.tracks = json.tracks.map((track) =>
      track.title === 'Something'
        ? {
            ...track,
            title:
              'Something: Live (Piano Mix) / Encore = Final [Remastered 2009]',
          }
        : track,
    );
    await route.fulfill({ response, json });
  });

  await page.goto('/');
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  const title = page
    .locator('#album-dialog .track-title')
    .filter({ hasText: 'Something: Live' });
  await expect(title).toBeVisible();
  await expect(title.locator('.track-title-link')).toHaveText([
    'Something',
    'Live',
    'Piano Mix',
    'Encore',
    'Final [Remastered 2009]',
  ]);
  await expect(title).toHaveText(
    'Something: Live (Piano Mix) / Encore = Final [Remastered 2009]',
  );

  await title.locator('.track-title-link').nth(4).click();

  await expect(page.locator('#album-dialog')).toBeHidden();
  await expectSearchQuery(page, 'track:="Final"');
});

test('playlist track title runs a track:= query and leaves the playlist view', async ({
  page,
}) => {
  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto('/?view=playlists');
  await page
    .locator('.playlist-card')
    .filter({ hasText: 'Boogie Nite' })
    .locator('.playlist-open')
    .click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(
    page.locator('.playlist-view .track-title').first(),
  ).toHaveText('Come Together');

  await page
    .locator('.playlist-view .track-title .track-title-link')
    .first()
    .click();

  await expectSearchQuery(page, 'track:="Come Together"');
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
});
