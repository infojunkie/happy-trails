import { expect, test, type Page } from '@playwright/test';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pinCard(page: Page, name: string) {
  return page.locator('.pin-card').filter({
    has: page.locator('.album-title', {
      hasText: new RegExp(`^${escapeRegExp(name)}$`),
    }),
  });
}

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

test('Pins mode is private and hidden while signed out', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#mode-pins')).toBeHidden();

  await page.goto('/?view=pins');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#mode-pins')).toBeHidden();
});

test('Pins mode shows albums, artists, and genres in pin order', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=pins');

  await expect(page.locator('#mode-pins')).toBeVisible();
  await expect(page.locator('#mode-pins')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.pin-card')).toHaveCount(3);
  await expect(page.locator('.pin-card .album-title')).toHaveText([
    'Abbey Road',
    'The Beatles',
    'Rock, USA',
  ]);
  await expect(pinCard(page, 'Abbey Road')).toContainText('The Beatles');
  const artistPin = pinCard(page, 'The Beatles');
  await expect(artistPin.locator('.pin-type')).toHaveText('Artist');
  await expect(artistPin.locator('.album-artist')).toHaveCount(0);
  await expect(artistPin.locator('.album-meta')).toHaveCount(0);
  await expect(artistPin.locator('.album-added')).toHaveCount(0);
  await expect(pinCard(page, 'Rock, USA').locator('.pin-type')).toHaveText(
    'Genre',
  );
  await expect(page.locator('#result-summary')).toHaveText('Showing 3 pins');
  await expect(page.locator('.facets')).toBeHidden();
  await expect(page.locator('#search-trigger')).toBeHidden();
  await expect(page.locator('#sort-button')).toBeHidden();
  await expect(page.locator('#play-all')).toBeHidden();
});

test('an album pin opens the album dialog', async ({ page }) => {
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(pinCard(page, 'Abbey Road')).toBeVisible();

  await pinCard(page, 'Abbey Road').locator('.album-open').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#album-dialog .dialog-title')).toHaveText(
    'Abbey Road',
  );
});

test('artist and genre pins run their translated searches', async ({ page }) => {
  await signIn(page);
  await page.goto('/?view=pins');

  await pinCard(page, 'The Beatles').locator('.pin-type').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'artist:"The Beatles"',
  );

  await page.locator('#mode-pins').click();
  await expect(pinCard(page, 'Rock, USA')).toBeVisible();
  await pinCard(page, 'Rock, USA').locator('.album-title').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'genre:"Rock" AND region:"USA"',
  );
});

test('non-album pins have a Play action for their query', async ({ page }) => {
  await signIn(page);
  await page.goto('/?view=pins');

  const artist = pinCard(page, 'The Beatles');
  await expect(artist.locator('.chip.album-play')).toBeVisible();
  await expect(
    pinCard(page, 'Rock, USA').locator('.chip.album-play'),
  ).toBeVisible();

  await artist.locator('.chip.album-play').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#mode-pins')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#player-queue-count')).toHaveText(/^[1-9]\d*$/);
});

test('the visible Pins list refreshes quietly in the background', async ({
  page,
}) => {
  await page.clock.install();
  let refreshRequests = 0;
  await page.route(/\/api\/pins\?refresh=1$/, async (route) => {
    refreshRequests += 1;
    await route.continue();
  });
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card').first()).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.clock.fastForward(65_000);
  await expect.poll(() => refreshRequests).toBeGreaterThan(0);
});

test('Pins refresh when the library index version changes', async ({ page }) => {
  await page.clock.install();
  let version = 1;
  let pinRequests = 0;
  await page.route(/\/api\/status$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { libraryVersion?: number };
    body.libraryVersion = version;
    await route.fulfill({ response, json: body });
  });
  await page.route(/\/api\/pins(?:\?.*)?$/, async (route) => {
    pinRequests += 1;
    await route.continue();
  });
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  const initialRequests = pinRequests;

  version = 2;
  await page.clock.fastForward(31_000);
  await expect.poll(() => pinRequests).toBeGreaterThan(initialRequests);
});

test('signing out while viewing pins returns to Albums', async ({ page }) => {
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card')).toHaveCount(3);

  await page.locator('#session-button').click();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('#mode-pins')).toBeHidden();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page).not.toHaveURL(/view=pins/);
  await expect(page.locator('.album-card').first()).toBeVisible();
});
