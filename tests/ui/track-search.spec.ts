import { test, expect } from '@playwright/test';
import { expandFacet, submitSearch } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
});

test('Tracks mode shows composer lines with clickable names', async ({ page }) => {
  await page.goto(
    `/?view=tracks&q=${encodeURIComponent('track:"come together"')}`,
  );
  const row = page
    .locator('.track-result')
    .filter({
      has: page.locator('.track-result-title', { hasText: /^Come Together$/ }),
    })
    .first();
  await expect(row).toBeVisible();
  await expect(row.locator('.track-composer')).toContainText('Composer');
  await expect(row.locator('.track-composer .composer-link')).toHaveText([
    'John Lennon',
    'Paul McCartney',
  ]);

  await row.locator('.composer-link', { hasText: 'John Lennon' }).click();
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'composer:"John Lennon"',
  );
});

test('Tracks mode switches results, paginates, and is restored in history', async ({
  page,
}) => {
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('#mode-tracks').click();
  await expect(page).toHaveURL(/[?&]view=tracks/);
  await expect(page.locator('#track-list')).toBeVisible();
  await expect(page.locator('#album-grid')).toBeHidden();
  await expect(page.locator('#load-more')).toHaveText('Load more tracks');

  const row = page
    .locator('.track-result', { has: page.locator('.track-result-title') })
    .first();
  await expect(row.locator('.cover')).toBeVisible();
  await expect(row.locator('.track-result-artist')).toBeVisible();
  await expect(row.locator('.track-result-album')).toBeVisible();
  await expect(row.locator('.track-result-duration')).toBeVisible();

  const tracksResponse = await page.request.get('/api/tracks?limit=1');
  expect(tracksResponse.ok()).toBeTruthy();
  const { total: trackTotal } = (await tracksResponse.json()) as {
    total: number;
  };
  const firstPage = Math.min(48, trackTotal);
  const secondPage = Math.min(firstPage + 48, trackTotal);
  await expect(page.locator('#result-summary')).toHaveText(
    `Showing ${firstPage.toLocaleString()} of ${trackTotal.toLocaleString()} tracks`,
  );
  if (firstPage < trackTotal) {
    await page.locator('#load-more').click();
    await expect(page.locator('#result-summary')).toHaveText(
      `Showing ${secondPage.toLocaleString()} of ${trackTotal.toLocaleString()} tracks`,
    );
  }

  await page.locator('#mode-albums').click();
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/view=tracks/);
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.locator('.track-result .track-result-title').first(),
  ).toBeVisible();
  await page.goForward();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
});

test('track search filters rows, facet counts, and track-mode regions', async ({
  page,
}) => {
  await page.goto('/?view=tracks');
  await expect(
    page.locator('.track-result .track-result-title').first(),
  ).toBeVisible();

  await submitSearch(page, 'track:"so what"');
  await expect(page.locator('.track-result')).toHaveCount(1);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 1 of 1 tracks',
  );
  const row = page.locator('.track-result').first();
  await expect(row.locator('.track-result-title')).toHaveText('So What');
  await expect(row.locator('.track-result-artist')).toContainText('Miles Davis');
  await expect(row.locator('.track-result-album')).toHaveText('Kind of Blue');

  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await expect(
    page.locator('#genre-list .facet-count').first(),
  ).toHaveAttribute('title', 'Count of matching tracks');
  await page.locator('#genre-list input[value="jazz"]').check();
  await expect(page).toHaveURL(/view=tracks/);
  await expect(page).toHaveURL(/genre%3A%22Jazz%22/);

  // Region filters use each track's own tag.
  await submitSearch(
    page,
    'region:Iceland album:"Putumayo - Family Gathering"',
  );
  await expect(page.locator('.track-result')).toHaveCount(1);
  await expect(page.locator('.track-result-title')).toHaveText(
    'Icelandic Track',
  );

  await page.goto('/?view=tracks&q=track%3A%22no-such-track%22');
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('#empty-title')).toHaveText('No tracks found');
  await expect(page.locator('#album-grid')).toBeHidden();
});

test('track queries open albums from Tracks and Album modes', async ({ page }) => {
  await page.goto('/?view=tracks');
  await expect(
    page.locator('.track-result .track-result-title').first(),
  ).toBeVisible();
  await submitSearch(page, 'track:"so what"');
  await expect(page.locator('.track-result')).toHaveCount(1);

  await page.locator('.track-result-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#dialog-title')).toHaveText('Kind of Blue');
  await expect(
    page.locator('#album-dialog .track-title', {
      hasText: 'Freddie Freeloader',
    }),
  ).toBeVisible();
  // A track-opened dialog must not inherit the track query.
  await expect(
    page.locator('#album-dialog .dialog-track-summary'),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/view=tracks/);

  // In Albums mode the same style of query finds the album.
  await page.goto('/?q=track%3A%22freddie%20freeloader%22');
  await expect(page.locator('.album-card')).toHaveCount(1);
  await expect(page.locator('.album-card .album-title')).toHaveText(
    'Kind of Blue',
  );
  await expect(page.locator('#album-grid')).toBeVisible();
  await expect(page.locator('#track-list')).toBeHidden();
});

test('mobile track rows expose play actions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto('/?view=tracks');
  await expect(
    page.locator('.track-result .track-result-title').first(),
  ).toBeVisible();
  await expect(page.locator('.track-result .track-play').first()).toBeVisible();
  const playCount = await page.locator('.track-result .track-play').count();
  await expect(page.locator('.track-result .play-icon')).toHaveCount(playCount);
});

test('track folder series show on track rows and filter in Tracks mode', async ({
  page,
}) => {
  await page.goto(
    `/?view=tracks&q=${encodeURIComponent('album:"World Sampler"')}`,
  );
  const row = page.locator('.track-result').first();
  await expect(row.locator('.track-result-title')).toHaveText(
    'World Sampler Track 1',
  );
  await expect(
    row.locator('.track-result-tags .chip:not(.chip-more)').last(),
  ).toHaveClass(/chip-serie/);
  const serieChip = row.locator('.track-result-tags .chip-serie');
  await expect(serieChip).toHaveText('Covers Collection');

  await serieChip.click();
  await expect(page.locator('#search')).toHaveValue(
    'album:"World Sampler" AND serie:"Covers Collection"',
  );
  await expect(page.locator('.track-result-title').first()).toHaveText(
    'World Sampler Track 1',
  );

  // The Series facet lists the track-only series in Tracks mode only.
  await expandFacet(page, '#serie-toggle', '#serie-panel');
  const facetRow = page.locator('#serie-list .facet-row', {
    hasText: 'Covers Collection',
  });
  await expect(facetRow).toBeVisible();
  await page.locator('#clear-serie').click();
  await page.locator('#mode-albums').click();
  await expect(facetRow).toHaveCount(0);
});
