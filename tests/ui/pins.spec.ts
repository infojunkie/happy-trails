import { expect, test, type Page } from '@playwright/test';
import { expandFacet, submitSearch } from './helpers.js';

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

test('Pins mode is private and signing out returns to Albums', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#mode-pins')).toBeHidden();
  await page.goto('/?view=pins');
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#mode-pins')).toBeHidden();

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

test('pin cards show their kinds and open dialogs or translated searches', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=pins');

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
  await expect(pinCard(page, 'Rock, USA').locator('.pin-type')).toHaveText(
    'Genre',
  );
  await expect(page.locator('#result-summary')).toHaveText('Showing 3 pins');

  // An album pin opens the dialog.
  await pinCard(page, 'Abbey Road').locator('.album-open').click();
  await expect(page.locator('#album-dialog .dialog-title')).toHaveText(
    'Abbey Road',
  );
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();

  // Artist and genre pins run their translated searches.
  await pinCard(page, 'The Beatles').locator('.pin-type').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'artist:"The Beatles"',
  );

  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card')).toHaveCount(3);
  await pinCard(page, 'Rock, USA').locator('.album-title').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'genre:"Rock" AND region:"USA"',
  );
});

test('search and facets filter pins by their targets', async ({ page }) => {
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card')).toHaveCount(3);

  // Pins keeps the search field and facets, but not the sort control.
  await expect(page.locator('#search-trigger')).toBeVisible();
  await expect(page.locator('#sort-button')).toBeHidden();
  await expect(page.locator('#genre-toggle')).toBeVisible();

  await submitSearch(page, 'composer:"George Harrison"');
  await expect(page.locator('.pin-card')).toHaveCount(2);
  await expect(page.locator('.pin-card .album-title')).toHaveText([
    'Abbey Road',
    'The Beatles',
  ]);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 2 of 3 pins',
  );
  await expect(page.locator('#mode-pins')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.locator('#active-filters .chip', {
      hasText: 'composer:"George Harrison"',
    }),
  ).toBeVisible();

  // The album pin opens with the current search applied to its tracks.
  await pinCard(page, 'Abbey Road').locator('.album-open').click();
  const dialog = page.locator('#album-dialog');
  await expect(dialog.locator('.dialog-title')).toHaveText('Abbey Road');
  await expect(dialog.locator('.track-title')).toHaveText([
    'Something',
    'While My Guitar Gently Weeps',
  ]);
  await expect(
    dialog.locator('.track-filter-option', { hasText: 'Matching tracks' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await dialog.locator('.track-filter-option', { hasText: 'Show all' }).click();
  await expect(dialog.locator('.track-row')).toHaveCount(5);
  await dialog.locator('.dialog-close').click();

  // Clearing the search restores every pin.
  await page.locator('[data-clear-filters]').click();
  await expect(page.locator('.pin-card')).toHaveCount(3);
  await expect(page.locator('#result-summary')).toHaveText('Showing 3 pins');

  // Selecting a facet filters pins in place without leaving Pins mode.
  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await page.locator('#genre-search').fill('Jazz');
  await page.locator('#genre-list input[value="jazz"]').check();
  await expect(page.locator('#mode-pins')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.pin-card')).toHaveCount(1);
  await expect(page.locator('.pin-card .album-title')).toHaveText([
    'Rock, USA',
  ]);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 1 of 3 pins',
  );

  // No matches shows the query-aware empty state.
  await page.locator('#clear-genres').click();
  await submitSearch(page, 'album:"kind of blue"');
  await expect(page.locator('.pin-card')).toHaveCount(0);
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('#empty-state')).toContainText(
    'No pins match this search',
  );
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 0 of 3 pins',
  );
});

test('clicking pins with an active search combines the queries', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card')).toHaveCount(3);

  await submitSearch(page, 'album:"abbey road"');
  await expect(page.locator('.pin-card')).toHaveCount(2);
  await pinCard(page, 'The Beatles').locator('.pin-type').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    '(album:"abbey road") AND (artist:"The Beatles")',
  );
  await expect(page.locator('.album-card:visible')).toHaveCount(1);
  await expect(page.locator('.album-card:visible .album-title')).toHaveText(
    'Abbey Road',
  );

  // The genre pin click combines the same way.
  await page.locator('#mode-pins').click();
  await expect(page.locator('.pin-card')).toHaveCount(2);
  await submitSearch(page, 'album:"world sampler"');
  await expect(page.locator('.pin-card')).toHaveCount(1);
  await expect(page.locator('.pin-card .album-title')).toHaveText([
    'Rock, USA',
  ]);
  await pinCard(page, 'Rock, USA').locator('.album-title').click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    '(album:"world sampler") AND (genre:"Rock" AND region:"USA")',
  );
  await expect(page.locator('.album-card:visible')).toHaveCount(1);
  await expect(page.locator('.album-card:visible .album-title')).toHaveText(
    'World Sampler',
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

test('the visible Pins list refreshes on a timer and a version change', async ({
  page,
}) => {
  await page.clock.install();
  let version = 1;
  let quietRefreshes = 0;
  let pinRequests = 0;
  await signIn(page);
  // Fetch the real status once; per-poll fetches can outlive the test and
  // dispose their responses under the fake clock.
  const status = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  await page.route(/\/api\/status$/, (route) =>
    route.fulfill({ json: { ...status, libraryVersion: version } }),
  );
  await page.route(/\/api\/pins(?:\?.*)?$/, async (route) => {
    pinRequests += 1;
    if (new URL(route.request().url()).searchParams.get('refresh') === '1') {
      quietRefreshes += 1;
    }
    await route.continue();
  });

  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card').first()).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.clock.fastForward(65_000);
  await expect.poll(() => quietRefreshes).toBeGreaterThan(0);
  // Let the quiet refresh finish so the version poll is not skipped while a
  // pins request is still in flight.
  await page.waitForLoadState('networkidle');

  const beforeVersionRefresh = pinRequests;
  version = 2;
  await page.clock.fastForward(31_000);
  await expect.poll(() => pinRequests).toBeGreaterThan(beforeVersionRefresh);
});
