import { test, expect } from '@playwright/test';

const ALBUM = 'World Sampler';
const ALBUM_QUERY = `album:"${ALBUM}"`;

test('+N expands tags on album cards, the dialog, and track rows', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent(ALBUM_QUERY)}`);
  const card = page.locator('.album-card', { hasText: ALBUM }).first();
  await expect(card).toBeVisible();

  // Album card.
  const cardMore = card.locator('.album-genres .chip-more');
  await expect(cardMore).toHaveText('+11 more');
  await expect(
    card.locator('.album-genres .chip-extra', { hasText: 'USA' }),
  ).toBeHidden();
  await cardMore.click();
  await expect(cardMore).toHaveText('Show less');
  await expect(
    card.locator('.album-genres .chip', { hasText: 'USA' }),
  ).toBeVisible();
  await cardMore.click();
  await expect(cardMore).toHaveText('+11 more');

  // Album dialog.
  await card.locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  const dialog = page.locator('#album-dialog');
  const dialogMore = dialog.locator('.dialog-genres .chip-more');
  await expect(dialogMore).toHaveText('+4 more');
  await dialogMore.click();
  await expect(
    dialog.locator('.dialog-genres .chip', { hasText: 'USA' }),
  ).toBeVisible();
  await expect(
    dialog.locator('.dialog-genres .chip', { hasText: 'Japan' }),
  ).toBeVisible();

  // Track rows.
  await page.goto(`/?view=tracks&q=${encodeURIComponent(ALBUM_QUERY)}`);
  const row = page
    .locator('.track-result', { has: page.locator('.track-result-title') })
    .first();
  await expect(row.locator('.track-result-title')).toHaveText(
    'World Sampler Track 1',
  );
  const rowMore = row.locator('.track-result-tags .chip-more');
  await expect(rowMore).toHaveText('+12 more');
  await rowMore.click();
  await expect(
    row.locator('.track-result-tags .chip', { hasText: 'USA' }),
  ).toBeVisible();
  await expect(
    row.locator('.track-result-tags .chip', { hasText: 'Reggae' }),
  ).toBeVisible();
});
