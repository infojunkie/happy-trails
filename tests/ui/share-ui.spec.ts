import { expect, test, type Page } from '@playwright/test';

interface ShareCall {
  title?: string;
  url?: string;
}

async function mockShare(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const calls: ShareCall[] = [];
    (
      window as unknown as { __shareCalls?: ShareCall[] }
    ).__shareCalls = calls;
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareCall) => {
        calls.push({ title: data.title, url: data.url });
      },
    });
  });
}

function shareCalls(page: Page): Promise<ShareCall[]> {
  return page.evaluate(() => {
    const calls = (window as unknown as { __shareCalls?: ShareCall[] })
      .__shareCalls;
    return calls ? [...calls] : [];
  });
}

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

function playlistKey(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

test('the album dialog shares the bare album URL', async ({ page }) => {
  await mockShare(page);
  await page.goto('/');
  await page
    .locator('.album-title', { hasText: /^Abbey Road$/ })
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  const albumPath = new URL(page.url()).pathname;
  expect(albumPath).toMatch(/^\/album\//);

  await page
    .locator('#album-dialog .dialog-actions .share-action')
    .click();
  await expect.poll(async () => (await shareCalls(page)).length).toBe(1);

  const [call] = await shareCalls(page);
  const shared = new URL(call?.url ?? 'http://invalid.test');
  expect(shared.pathname).toBe(albumPath);
  expect(shared.search).toBe('');
  expect(call?.title).toBe('Abbey Road — The Beatles');
});

test('the results toolbar shares the current search', async ({ page }) => {
  await mockShare(page);
  await page.goto(
    `/?q=${encodeURIComponent('album:"abbey road"')}&sort=artist&order=asc&view=tracks`,
  );

  const share = page.locator('#share-search');
  await expect(share).toBeVisible();
  await share.click();
  await expect.poll(async () => (await shareCalls(page)).length).toBe(1);

  const [call] = await shareCalls(page);
  const shared = new URL(call?.url ?? 'http://invalid.test');
  expect(shared.pathname).toBe('/');
  expect(shared.searchParams.get('q')).toBe('album:"abbey road"');
  expect(shared.searchParams.get('sort')).toBe('artist');
  expect(shared.searchParams.get('order')).toBe('asc');
  expect(shared.searchParams.get('view')).toBe('tracks');
  expect(call?.title).toContain('album:"abbey road"');
});

test('the search share control is hidden on the default listing', async ({
  page,
}) => {
  await mockShare(page);
  await page.goto('/');
  await expect(page.locator('#share-search')).toBeHidden();
});

test('shared playlists share from the detail only', async ({ page }) => {
  await mockShare(page);
  await page.goto('/?view=playlists');

  const card = page.locator('.playlist-card').filter({
    has: page.locator('.playlist-card-name', { hasText: /^Boogie Nite$/ }),
  });
  await expect(card).toBeVisible();
  await expect(card.locator('button[title^="Share"]')).toHaveCount(0);

  await card.locator('.playlist-open').click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  const detailShare = page.locator('.playlist-actions .share-action');
  await expect(detailShare).toBeVisible();
  await detailShare.click();
  await expect.poll(async () => (await shareCalls(page)).length).toBe(1);

  const key = playlistKey('playlist_shared_normal/boogie');
  const [call] = await shareCalls(page);
  expect(new URL(call?.url ?? 'http://invalid.test').pathname).toBe(
    `/playlist/${key}`,
  );
  expect(call?.title).toBe('Boogie Nite');
});

test('personal playlists expose no share controls', async ({ page }) => {
  await mockShare(page);
  await signIn(page);
  await page.goto('/?view=playlists');

  const card = page.locator('.playlist-card').filter({
    has: page.locator('.playlist-card-name', { hasText: /^FIXME$/ }),
  });
  await expect(card).toBeVisible();

  await card.locator('.playlist-open').click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page.locator('.playlist-actions .share-action')).toHaveCount(0);
});

test('the pins view exposes no share control', async ({ page }) => {
  await mockShare(page);
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('#mode-pins')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#share-search')).toBeHidden();
});

test('copies the link when native share is unavailable', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'clipboard permissions are Chromium-only',
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: undefined,
    });
  });

  await page.goto('/?q=Jazz');
  await page.locator('#share-search').click();
  await expect(page.locator('#toast')).toHaveText('Link copied to clipboard');

  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(new URL(copied).searchParams.get('q')).toBe('Jazz');
});
