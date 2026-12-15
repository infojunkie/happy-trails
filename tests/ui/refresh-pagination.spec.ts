import { expect, test, type Page } from '@playwright/test';

async function fulfillVersion(
  route: import('@playwright/test').Route,
  version: number,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const response = await route.fetch();
  const body = (await response.json()) as Record<string, unknown>;
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ...body, libraryVersion: version, ...extra }),
  });
}

async function routeRebuild(
  page: Page,
  getDataVersion: () => number,
): Promise<void> {
  await page.route('**/api/status**', async (route) => {
    await fulfillVersion(route, 2, { pageSize: 2 });
  });
  await page.route('**/api/genres**', async (route) => {
    await fulfillVersion(route, getDataVersion());
  });
  for (const path of ['/api/albums', '/api/tracks']) {
    await page.route(`**${path}**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname !== path) {
        await route.continue();
        return;
      }
      await fulfillVersion(route, getDataVersion());
    });
  }
}

test('refresh restores loaded pages and scroll position after a rebuild', async ({
  page,
}) => {
  let dataVersion = 1;
  await routeRebuild(page, () => dataVersion);

  await page.setViewportSize({ width: 1280, height: 320 });
  await page.goto('/');
  await expect(page.locator('.album-card')).toHaveCount(2);
  await expect(page.locator('#refresh-button')).toBeEnabled();

  const albumOffsets: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/albums') {
      albumOffsets.push(url.searchParams.get('offset') ?? '');
    }
  });

  for (const count of [4, 6, 8]) {
    await page.locator('#load-more').click();
    await expect(page.locator('.album-card')).toHaveCount(count);
  }

  await page.evaluate(() => window.scrollTo(0, 220));
  const beforeScroll = await page.evaluate(() => window.scrollY);
  expect(beforeScroll).toBeGreaterThan(0);

  albumOffsets.length = 0;
  dataVersion = 2;
  await page.locator('#refresh-button').click();

  await expect.poll(() => albumOffsets.length).toBe(4);
  await expect(page.locator('.album-card')).toHaveCount(8);
  await expect(page.locator('#refresh-button')).toBeDisabled();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBe(beforeScroll);
  expect(albumOffsets).toEqual(['0', '2', '4', '6']);
});

test('refresh restores loaded pages and scroll position in Tracks mode', async ({
  page,
}) => {
  let dataVersion = 1;
  await routeRebuild(page, () => dataVersion);

  await page.setViewportSize({ width: 1280, height: 320 });
  await page.goto('/?view=tracks');
  await expect(page.locator('#track-list .track-result')).toHaveCount(2);
  await expect(page.locator('#refresh-button')).toBeEnabled();

  const trackOffsets: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/tracks') {
      trackOffsets.push(url.searchParams.get('offset') ?? '');
    }
  });

  for (const count of [4, 6, 8]) {
    await page.locator('#load-more').click();
    await expect(page.locator('#track-list .track-result')).toHaveCount(count);
  }

  await page.evaluate(() => window.scrollTo(0, 220));
  const beforeScroll = await page.evaluate(() => window.scrollY);
  expect(beforeScroll).toBeGreaterThan(0);

  trackOffsets.length = 0;
  dataVersion = 2;
  await page.locator('#refresh-button').click();

  await expect.poll(() => trackOffsets.length).toBe(4);
  await expect(page.locator('#track-list .track-result')).toHaveCount(8);
  await expect(page.locator('#refresh-button')).toBeDisabled();
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBe(beforeScroll);
  expect(trackOffsets).toEqual(['0', '2', '4', '6']);
});

test('refresh reloads all loaded pages of an open playlist', async ({
  page,
}) => {
  let dataVersion = 1;
  await routeRebuild(page, () => dataVersion);

  await page.goto('/');
  await expect(page.locator('.album-card')).toHaveCount(2);

  await page.locator('#mode-playlists').click();
  const card = page.locator('.playlist-card').filter({
    has: page.locator('.playlist-card-name', { hasText: /^Boogie Nite$/ }),
  });
  await expect(card).toBeVisible();
  await card.locator('.playlist-open').click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(2);
  await expect(page.locator('#load-more')).toBeVisible();

  await page.locator('#load-more').click();
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(3);

  const requests: Array<{ offset: string; refresh: string }> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith('/api/playlists/') &&
      url.pathname.endsWith('/tracks')
    ) {
      requests.push({
        offset: url.searchParams.get('offset') ?? '',
        refresh: url.searchParams.get('refresh') ?? '',
      });
    }
  });

  dataVersion = 2;
  await page.locator('#refresh-button').click();

  await expect.poll(() => requests.length).toBe(2);
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(3);
  await expect(page.locator('#refresh-button')).toBeDisabled();
  expect(requests).toEqual([
    { offset: '0', refresh: '1' },
    { offset: '2', refresh: '1' },
  ]);
});
