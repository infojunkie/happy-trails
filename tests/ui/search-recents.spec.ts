import { test, expect } from '@playwright/test';
import { SEARCH_HISTORY_KEY } from '../../src/client/searchHistory.js';
import {
  expandFacet,
  expectSummaryFor,
  openSearch,
  submitSearch,
} from './helpers.js';

async function overrideStatus(
  page: import('@playwright/test').Page,
  patch: Record<string, unknown>,
): Promise<void> {
  // Fetch the real status once; per-request fetches slow the page under load
  // and can be disposed when the test ends.
  const body = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  await page.route('**/api/status', (route) =>
    route.fulfill({ json: { ...body, ...patch } }),
  );
}

test('drafts are inert until submit; dismissals discard them; empty submit clears', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  // A draft never refreshes results, the URL, or the header trigger.
  const input = await openSearch(page);
  await input.fill('b');
  await input.fill('be');
  await expectSummaryFor(page);
  expect(new URL(page.url()).searchParams.get('q')).toBeNull();
  await expect(page.locator('#search-trigger')).toHaveValue('');

  // Enter applies the query, closes the dialog, and records history.
  await input.press('Enter');
  await expect(page.locator('#search-dialog')).toBeHidden();
  await expectSummaryFor(page, { q: 'be' });
  expect(new URL(page.url()).searchParams.get('q')).toBe('be');
  await expect(page.locator('#search-trigger')).toHaveValue('be');

  const reopened = await openSearch(page);
  await expect(reopened).toHaveValue('be');
  await reopened.fill('beat');
  await reopened.press('Enter');
  await expectSummaryFor(page, { q: 'beat' });

  // Each submit is its own history entry.
  await page.goBack();
  await expectSummaryFor(page, { q: 'be' });
  await page.goBack();
  await expectSummaryFor(page);

  // Escape, the close button, and the backdrop discard the draft.
  await page.goto('/?q=beatles');
  await expectSummaryFor(page, { q: 'beatles' });
  for (const dismissal of ['escape', 'button', 'backdrop'] as const) {
    const draft = await openSearch(page);
    await draft.fill(`draft-${dismissal}`);
    if (dismissal === 'escape') {
      await page.keyboard.press('Escape');
    } else if (dismissal === 'button') {
      await page.locator('#search-dialog-close').click();
    } else {
      await page.mouse.click(4, 4);
    }
    await expect(page.locator('#search-dialog')).toBeHidden();
    await expect(page.locator('#search-trigger')).toHaveValue('beatles');
    await expectSummaryFor(page, { q: 'beatles' });
  }

  // An empty submit clears the applied query.
  await submitSearch(page, '');
  await expectSummaryFor(page);
  await expect(page.locator('#search-trigger')).toHaveValue('');
  await expect(page).not.toHaveURL(/[?&]q=/);
});

test('recent searches recall, deduplicate, and survive reloads', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  await submitSearch(page, 'beatles');
  await submitSearch(page, 'miles');

  // Up/Down walk the saved searches and restore the original draft.
  const input = await openSearch(page);
  await expect(page.locator('#search-history-hint')).toBeVisible();
  const prevButton = page.locator('#search-history-prev');
  const nextButton = page.locator('#search-history-next');
  await expect(prevButton).toBeVisible();
  await expect(nextButton).toBeVisible();
  await input.fill('draft');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('miles');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('beatles');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('beatles');
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveValue('miles');
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveValue('draft');

  // The history buttons mirror the Up/Down keys.
  await prevButton.click();
  await expect(input).toHaveValue('miles');
  await expect(input).toBeFocused();
  await prevButton.click();
  await expect(input).toHaveValue('beatles');
  await nextButton.click();
  await expect(input).toHaveValue('miles');
  await nextButton.click();
  await expect(input).toHaveValue('draft');
  await page.keyboard.press('Escape');

  // Case-insensitive deduplication keeps the newest spelling first.
  await submitSearch(page, 'Beatles');
  await submitSearch(page, 'miles');
  await submitSearch(page, 'beatles');
  const stored = await page.evaluate((key) => {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
  }, SEARCH_HISTORY_KEY);
  expect(stored).toEqual(['beatles', 'miles']);

  // After a reload the applied query is the newest entry, so Up skips it.
  await page.reload();
  await expect(page.locator('.album-card').first()).toBeVisible();
  const reopened = await openSearch(page);
  await page.keyboard.press('ArrowUp');
  await expect(reopened).toHaveValue('miles');
  await page.keyboard.press('ArrowUp');
  await expect(reopened).toHaveValue('miles');
  await page.keyboard.press('ArrowDown');
  await expect(reopened).toHaveValue('beatles');
});

test('link searches are remembered but facet selections are not', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  await submitSearch(page, 'beatles');
  await page
    .locator('.album-card .artist-link', { hasText: 'The Beatles' })
    .first()
    .click();
  await expectSummaryFor(page, { q: 'artist:"The Beatles"' });

  await expandFacet(page, '#genre-toggle', '#genre-panel');
  await page.locator('#genre-list input[value="jazz"]').check();
  // The facet is appended to the link search instead of replacing it.
  await expectSummaryFor(page, {
    q: 'artist:"The Beatles" AND genre:"Jazz"',
  });

  const input = await openSearch(page);
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('artist:"The Beatles"');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('beatles');
});

test('the history limit and disabled state come from the server', async ({
  page,
}) => {
  await overrideStatus(page, { searchHistoryLimit: 2 });
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  await submitSearch(page, 'one');
  await submitSearch(page, 'two');
  await submitSearch(page, 'three');
  const stored = await page.evaluate((key) => {
    return JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
  }, SEARCH_HISTORY_KEY);
  expect(stored).toEqual(['three', 'two']);

  const input = await openSearch(page);
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('two');
  await page.keyboard.press('ArrowUp');
  await expect(input).toHaveValue('two');
  await page.keyboard.press('ArrowDown');
  await expect(input).toHaveValue('three');
  await page.keyboard.press('Escape');

  // A limit of 0 disables history entirely.
  await page.evaluate((key) => localStorage.removeItem(key), SEARCH_HISTORY_KEY);
  await page.unroute('**/api/status');
  await overrideStatus(page, { searchHistoryLimit: 0 });
  await page.reload();
  // The reloaded query has no matches; wait for the result summary so the
  // loading skeletons (which also use .album-card) cannot mask the state.
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 0 of 0 albums',
  );
  await submitSearch(page, 'beatles');

  const disabled = await openSearch(page);
  await expect(page.locator('#search-history-hint')).toBeHidden();
  await disabled.fill('draft');
  await page.keyboard.press('ArrowUp');
  await expect(disabled).toHaveValue('draft');
  expect(
    await page.evaluate((key) => localStorage.getItem(key), SEARCH_HISTORY_KEY),
  ).toBeNull();
});
