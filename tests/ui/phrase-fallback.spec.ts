import { test, expect } from '@playwright/test';
import { expectSummaryFor } from './helpers.js';

const FALLBACK_NOTE =
  'No exact phrase matches — showing results containing all words.';

test('freeform phrases fall back to all words and show a notice', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('miles coltrane')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#search-fallback-note')).toBeVisible();
  await expect(page.locator('#search-fallback-note')).toHaveText(
    FALLBACK_NOTE,
  );
  await expect(page.locator('#search')).toHaveValue('miles coltrane');
  const result = await expectSummaryFor(page, { q: 'miles coltrane' });
  expect(result.fallback).toBe('all-words');
  expect(result.total).toBe(1);

  // Explicit quotes stay phrase-only and do not show the fallback notice.
  await page.goto(`/?q=${encodeURIComponent('"miles coltrane"')}`);
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('#search-fallback-note')).toBeHidden();
  await expectSummaryFor(page, { q: '"miles coltrane"' });
});

test('Tracks, Artists, and Pins modes use mode-specific phrase fallback', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('guitar harrison')}&view=tracks`);
  await expect(page.locator('.track-result')).toHaveCount(1);
  await expect(page.locator('.track-result-title')).toHaveText([
    'While My Guitar Gently Weeps',
  ]);
  await expect(page.locator('#search-fallback-note')).toBeVisible();

  await page.goto(
    `/?q=${encodeURIComponent('miles coltrane')}&view=artists`,
  );
  await expect(page.locator('#artists-view .artist-card')).toHaveCount(1);
  await expect(page.locator('#artists-view .album-title')).toHaveText([
    'Miles Davis',
  ]);
  await expect(page.locator('#search-fallback-note')).toBeVisible();

  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();
  await page.goto(
    `/?q=${encodeURIComponent('harrison beatles')}&view=pins`,
  );
  await expect(page.locator('.pin-card')).toHaveCount(2);
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 2 of 3 pins',
  );
  await expect(page.locator('#search-fallback-note')).toBeVisible();
});

test('album dialog shows the phrase fallback notice and matching tracks', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('beatles harrison')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(
    page.locator('#album-dialog .dialog-fallback-note'),
  ).toHaveText(
    'No exact phrase matches — showing tracks that contributed to this album’s match.',
  );
  await expect(page.locator('#album-dialog')).toContainText('Something');
  await expect(page.locator('#album-dialog')).toContainText(
    'While My Guitar Gently Weeps',
  );
});

test('album dialog matching includes tracks contributing separate terms', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('john george')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(
    page.locator('#album-dialog .dialog-fallback-note'),
  ).toBeVisible();
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Come Together',
    'Something',
    'While My Guitar Gently Weeps',
    'Come Together (Take 1)',
  ]);
  await expect(
    page.locator('#album-dialog .track-filter-option', {
      hasText: 'Matching tracks',
    }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('#album-dialog .track-row', {
      hasText: "Maxwell's Silver Hammer",
    }),
  ).toHaveCount(0);
});
