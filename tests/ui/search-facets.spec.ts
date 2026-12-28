import { test, expect } from '@playwright/test';
import type {
  AlbumsResponse,
  GenresResponse,
} from '../../src/shared/types.js';
import {
  expandFacet,
  expectSummaryFor,
  selectSortField,
  selectSortOrder,
  submitSearch,
} from './helpers.js';

async function expectFirstApiAlbum(
  page: import('@playwright/test').Page,
  result: AlbumsResponse,
): Promise<void> {
  if (result.total === 0) {
    await expect(page.locator('#empty-state')).toBeVisible();
    return;
  }
  const title = result.albums[0]?.album;
  if (title) {
    await expect(
      page.locator('.album-card', { hasText: title }).first(),
    ).toBeVisible();
  }
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();
});

test('header, default facets, and responsive disclosures', async ({ page }) => {
  await expect(page.locator('a.brand')).toHaveAttribute('href', '/');
  await expect(page.locator('#search-trigger')).toBeVisible();
  await expect(page.locator('#sort-button')).toBeVisible();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('.album-card .cover-initials').first()).toBeVisible();
  await expectSummaryFor(page);

  // All facet sections start collapsed.
  for (const name of ['genre', 'region', 'serie']) {
    await expect(page.locator(`#${name}-toggle`)).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.locator(`#${name}-panel`)).toBeHidden();
  }
  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await expect(page.locator('#genre-list input[value="jazz"]')).toBeVisible();
  await expect(page.locator('#genre-search')).toBeVisible();

  // Mobile: sections toggle independently and stay under user control when
  // the breakpoint changes.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#genre-panel')).toBeVisible();
  await page.locator('#region-toggle').click();
  await expect(page.locator('#region-panel')).toBeVisible();
  await page.locator('#genre-toggle').click();
  await expect(page.locator('#genre-panel')).toBeHidden();
  await expect(page.locator('#region-panel')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('#region-panel')).toBeVisible();
});

test('genre and region facets write query terms, combine, and clear', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await expandFacet(page, '#region-toggle', '#region-panel');

  await page.locator('#genre-search').fill('Jaz');
  await page.locator('#genre-list input[value="jazz"]').check();
  const jazzQ = 'genre:"Jazz"';
  const jazz = await expectSummaryFor(page, { q: jazzQ });
  expect(jazz.total).toBeGreaterThan(0);
  await expectFirstApiAlbum(page, jazz);
  await expect(page.locator('#search')).toHaveValue(jazzQ);
  await expect(
    page.locator('#active-filters .chip', { hasText: jazzQ }),
  ).toBeVisible();

  await page.locator('#genre-search').fill('');
  await page.locator('#genre-list input[value="folk"]').check();
  const anyQ = 'genre:"Jazz" OR genre:"Folk"';
  await expectSummaryFor(page, { q: anyQ });
  await expect(page.locator('#search')).toHaveValue(anyQ);

  await page.locator('input[name="genre-mode"][value="all"]').check();
  await expectSummaryFor(page, { q: 'genre:"Jazz" AND genre:"Folk"' });
  await page.locator('input[name="genre-mode"][value="any"]').check();
  await expectSummaryFor(page, { q: anyQ });

  await page.locator('#clear-genres').click();
  await expectSummaryFor(page);
  await expect(page.locator('#active-filters .chip')).toHaveCount(0);

  await page.locator('#region-search').fill('Port');
  await page.locator('#region-list input[value="portugal"]').check();
  const portugalQ = 'region:"Portugal"';
  await expectSummaryFor(page, { q: portugalQ });
  await expect(page.locator('#search')).toHaveValue(portugalQ);
  await expect(
    page.locator('#active-filters .chip', { hasText: portugalQ }),
  ).toBeVisible();

  await page.locator('#clear-regions').click();
  await expectSummaryFor(page);
  await page.locator('#region-search').fill('');

  await page.locator('#region-list input[value="spain"]').check();
  await page.locator('#region-list input[value="catalonia"]').check();
  await page.locator('input[name="region-mode"][value="all"]').check();
  await expectSummaryFor(page, {
    q: 'region:"Spain" AND region:"Catalonia"',
  });
  await page.locator('#clear-regions').click();
  await expectSummaryFor(page);

  // Genre and region groups combine with AND.
  await page.locator('#genre-list input[value="jazz"]').check();
  await page.locator('#region-list input[value="brazil"]').check();
  const combined = '(genre:"Jazz") AND (region:"Brazil")';
  await expect(page.locator('#search')).toHaveValue(combined);
  await expectSummaryFor(page, { q: combined });
  await page.locator('#clear-genres').click();
  await expect(page.locator('#search')).toHaveValue('region:"Brazil"');

  // A typed facet query mirrors the checkboxes and match mode.
  await submitSearch(page, 'genre:"Jazz" AND genre:"Folk"');
  await expect(page.locator('#genre-list input[value="jazz"]')).toBeChecked();
  await expect(page.locator('#genre-list input[value="folk"]')).toBeChecked();
  await expect(
    page.locator('input[name="genre-mode"][value="all"]'),
  ).toBeChecked();
});

test('active pills split top-level AND clauses and remove one clause', async ({
  page,
}) => {
  const query = '(album:"songhai") AND artist:"Ketama"';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page.locator('.album-card').first()).toBeVisible();

  const pills = page.locator('#active-filters .chip');
  const labels = async (): Promise<string[]> =>
    pills.evaluateAll((nodes) =>
      nodes.map((node) => node.querySelector('span')?.textContent ?? ''),
    );
  // Parentheses around a single term are not shown in the pill label.
  expect(await labels()).toEqual(['album:"songhai"', 'artist:"Ketama"']);

  await pills.filter({ hasText: 'artist:"Ketama"' }).click();
  await expect(page.locator('#search')).toHaveValue('(album:"songhai")');
  await expectSummaryFor(page, { q: '(album:"songhai")' });
  expect(await labels()).toEqual(['album:"songhai"']);

  // Redundant doubled parentheses collapse to a single term label.
  await page.goto(
    `/?q=${encodeURIComponent('((album:"songhai")) AND ((artist:"Ketama"))')}`,
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
  expect(await labels()).toEqual(['album:"songhai"', 'artist:"Ketama"']);

  // A top-level OR group is a single clause/pill.
  await page.goto(
    `/?q=${encodeURIComponent('genre:"Jazz" OR genre:"Folk"')}`,
  );
  await expect(page.locator('.album-card').first()).toBeVisible();
  expect(
    await page
      .locator('#active-filters .chip')
      .evaluateAll((nodes) =>
        nodes.map((node) => node.querySelector('span')?.textContent ?? ''),
      ),
  ).toEqual(['genre:"Jazz" OR genre:"Folk"']);
});

test('series facets write an any query and clear', async ({ page }) => {
  await expandFacet(page, '#serie-toggle', '#serie-panel');
  const blueNote = page.locator('#serie-list .facet-row', {
    hasText: 'Blue Note',
  });
  const rockCandy = page.locator('#serie-list .facet-row', {
    hasText: 'Rock Candy',
  });

  await blueNote.locator('input[type="checkbox"]').check();
  await expect(page.locator('#search')).toHaveValue('serie:"Blue Note"');
  await expectSummaryFor(page, { q: 'serie:"Blue Note"' });
  await expect(
    page.locator('.album-card', { hasText: 'Blue Train {Blue Note}' }).first(),
  ).toBeVisible();

  await rockCandy.locator('input[type="checkbox"]').check();
  const both = 'serie:"Blue Note" OR serie:"Rock Candy"';
  await expect(page.locator('#search')).toHaveValue(both);
  await expectSummaryFor(page, { q: both });
  await expect(page.locator('#clear-serie')).toBeVisible();

  await page.locator('#clear-serie').click();
  await expect(page.locator('#search')).toHaveValue('');
  await expectSummaryFor(page);
  await expect(blueNote.locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(rockCandy.locator('input[type="checkbox"]')).not.toBeChecked();
});

test('facet counts follow the Albums/Tracks mode', async ({ page }) => {
  const response = await page.request.get('/api/genres');
  expect(response.ok()).toBeTruthy();
  const facets = (await response.json()) as GenresResponse;
  const jazz = facets.genres.find((genre) => genre.name === 'Jazz');
  expect(jazz).toBeTruthy();
  if (!jazz) return;
  expect(jazz.trackCount).not.toBe(jazz.albumCount);

  await expandFacet(page, '#genre-toggle', '#genre-panel');
  const row = page.locator('#genre-list .facet-row').filter({
    has: page.locator('input[value="jazz"]'),
  });
  const count = row.locator('.facet-count');
  await expect(count).toHaveText(jazz.albumCount.toLocaleString());

  await page.locator('#mode-tracks').click();
  await expect(count).toHaveText(jazz.trackCount.toLocaleString());
  await expect(count).toHaveAttribute('title', 'Count of matching tracks');

  await page.locator('#mode-albums').click();
  await expect(count).toHaveText(jazz.albumCount.toLocaleString());
});

test('facet query URLs restore checkboxes and pills', async ({ page }) => {
  const query = '(genre:"Jazz") AND (region:"Brazil")';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await expandFacet(page, '#region-toggle', '#region-panel');

  await expect(page.locator('#genre-list input[value="jazz"]')).toBeChecked();
  await expect(page.locator('#region-list input[value="brazil"]')).toBeChecked();
  await expectSummaryFor(page, { q: query });
  await expect(
    page.locator('#active-filters .chip', { hasText: 'genre:"Jazz"' }),
  ).toBeVisible();
  await expect(
    page.locator('#active-filters .chip', { hasText: 'region:"Brazil"' }),
  ).toBeVisible();
});

test('sort menu changes sort and order while keeping the other choice', async ({
  page,
}) => {
  await page.locator('#sort-button').click();
  await expect(page.locator('#sort-panel')).toBeVisible();
  await expect(
    page.locator('#sort-field-options .sort-option[data-key="added"]'),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('#sort-order-options .sort-option[data-key="desc"]'),
  ).toHaveAttribute('aria-pressed', 'true');

  await page
    .locator('#sort-field-options .sort-option[data-key="artist"]')
    .click();
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Artist name · Descending',
  );

  await selectSortOrder(page, 'asc');
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Artist name · Ascending',
  );
  await expect(page).toHaveURL(/sort=artist/);
  await expect(page).toHaveURL(/order=asc/);

  // A deep-linked sort is reflected and can be reset.
  await page.goto('/?q=artist%3Abeatles&sort=album');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Album name · Descending',
  );
  await expectSummaryFor(page, { q: 'artist:beatles', sort: 'album' });
  await selectSortField(page, 'added');
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Added on · Descending',
  );
  await expect(page).not.toHaveURL(/sort=/);
});

test('Back and Forward restore search and sort states', async ({ page }) => {
  await submitSearch(page, 'beatles');
  await expectSummaryFor(page, { q: 'beatles' });
  await submitSearch(page, 'miles');
  await expectSummaryFor(page, { q: 'miles' });

  await page.goBack();
  await expect(page.locator('#search')).toHaveValue('beatles');
  await expectSummaryFor(page, { q: 'beatles' });

  await page.goBack();
  await expect(page.locator('#search')).toHaveValue('');
  await expectSummaryFor(page);

  await page.goForward();
  await expect(page.locator('#search')).toHaveValue('beatles');

  await selectSortField(page, 'album');
  await expectSummaryFor(page, { q: 'beatles', sort: 'album' });
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Album name · Descending',
  );

  await page.goBack();
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Added on · Descending',
  );
  await expectSummaryFor(page, { q: 'beatles' });
});

test('random sort hides Order and reshuffles with a new seed', async ({
  page,
}) => {
  await selectSortField(page, 'random');
  await expect(page.locator('#sort-button-text')).toHaveText('Random');
  const firstSeed = new URL(page.url()).searchParams.get('seed');
  expect(firstSeed).toBeTruthy();

  await page.locator('#sort-button').click();
  await expect(page.locator('#sort-order-group')).toBeHidden();
  await page
    .locator('#sort-field-options .sort-option[data-key="random"]')
    .click();
  await expect
    .poll(() => new URL(page.url()).searchParams.get('seed'))
    .not.toBe(firstSeed);

  await selectSortField(page, 'added');
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Added on · Descending',
  );
  await expect(page).not.toHaveURL(/seed=/);
});

test('fielded, quoted, boolean, and NOT expressions work', async ({ page }) => {
  await submitSearch(page, 'composer:jobim');
  const composer = await expectSummaryFor(page, { q: 'composer:jobim' });
  expect(composer.total).toBeGreaterThan(0);
  await expect(
    page.locator('.album-card', { hasText: 'Getz/Gilberto' }),
  ).toBeVisible();

  await submitSearch(page, 'album:"abbey road"');
  const phrase = await expectSummaryFor(page, { q: 'album:"abbey road"' });
  await expectFirstApiAlbum(page, phrase);
  await expect(page.locator('#result-summary')).toHaveText(
    `Showing ${Math.min(phrase.total, 48).toLocaleString()} of ${phrase.total.toLocaleString()} albums`,
  );

  await submitSearch(page, 'album:road OR artist:beatles');
  await expectSummaryFor(page, { q: 'album:road OR artist:beatles' });

  const not = 'NOT(album:"abbey road")';
  await submitSearch(page, not);
  await expectSummaryFor(page, { q: not });
  await expect(
    page.locator('.album-card .album-title', { hasText: /^Abbey Road$/ }),
  ).toHaveCount(0);
  await expect(
    page.locator('.album-card .album-title', { hasText: /^Kind of Blue$/ }),
  ).toBeVisible();

  await submitSearch(page, 'foo:bar');
  await expectSummaryFor(page, { q: 'foo:bar' });
  await expect(page.locator('#empty-state')).toBeVisible();
  await page.locator('#empty-clear').click();
  await expectSummaryFor(page);
});

test('help dialog shows fields, About smoke, and runs an example', async ({
  page,
}) => {
  await page.locator('#search-help-button').click();
  await expect(page.locator('#search-help-dialog')).toBeVisible();
  const sections = page.locator('.help-section');
  await expect(sections).toHaveCount(3);

  await sections.nth(1).locator('summary').click();
  await expect(sections.nth(1)).toHaveAttribute('open');
  await expect(page.locator('.search-help-fields')).toContainText('composer:');
  await expect(page.locator('.search-help-fields')).toContainText('albumartist:');
  await expect(page.locator('.search-help-fields')).toContainText(
    'albumartist:Beatles',
  );
  await expect(page.locator('.search-help-fields')).toContainText(
    'albumartist:=="The Beatles"',
  );
  await expect(page.locator('.search-help-fields')).toContainText('genre:');
  await expect(page.locator('#search-help-dialog')).toContainText(
    'album:="abbey road"',
  );
  await expect(page.locator('#search-help-dialog')).toContainText('=road');
  await expect(page.locator('#search-help-dialog')).toContainText(
    'Most fields match substrings',
  );
  await expect(page.locator('.search-help-fields')).toContainText('region:');
  await expect(page.locator('#search-help-dialog')).toContainText('==');
  await expect(
    page.locator('[data-search-example=\'albumartist:=="The Beatles"\']'),
  ).toBeVisible();
  await expect(page.locator('#search-help-dialog')).not.toContainText(
    'folded',
  );

  await sections.nth(2).locator('summary').click();
  await expect(page.locator('#about-name')).toHaveText('happy-trails');
  await expect(page.locator('#about-version')).toHaveText(
    /^\d+\.\d+\.\d+ · schema \d+$/,
  );

  await page
    .locator('[data-search-example=\'album:"abbey road"\']')
    .click();
  await expect(page.locator('#search-help-dialog')).toBeHidden();
  await expect(page.locator('#search')).toHaveValue('album:"abbey road"');
  await expectSummaryFor(page, { q: 'album:"abbey road"' });
});

test('the header brand resets search, mode, view, filters, and sort', async ({
  page,
}) => {
  await page.goto(
    `/?q=${encodeURIComponent('genre:"Jazz"')}&view=tracks&sort=artist&order=asc&layout=coverflow`,
  );
  await expect(page.locator('.track-result').first()).toBeVisible();
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Artist name · Ascending',
  );
  await expect(page.locator('#active-filters')).toBeVisible();
  await expect(
    page.locator('#view-switch button[data-view="coverflow"]'),
  ).toHaveAttribute('aria-pressed', 'true');
  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await expandFacet(page, '#serie-toggle', '#serie-panel');

  await page.locator('a.brand').click();

  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search')).toHaveValue('');
  await expect(page.locator('#sort-button-text')).toHaveText(
    'Added on · Descending',
  );
  await expect(page.locator('#active-filters')).toBeHidden();
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => location.pathname + location.search))
    .toBe('/');

  // The album view resets to the grid and is saved as the preference.
  await expect(
    page.locator('#view-switch button[data-view="grid"]'),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.cf-root')).toHaveCount(0);
  expect(
    await page.evaluate(() => localStorage.getItem('happy-trails.album-view')),
  ).toBe('grid');

  // All sidebar filter sections collapse.
  for (const name of ['genre', 'region', 'serie']) {
    await expect(page.locator(`#${name}-toggle`)).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.locator(`#${name}-panel`)).toBeHidden();
  }

  await page.goBack();
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search')).toHaveValue('genre:"Jazz"');
});
