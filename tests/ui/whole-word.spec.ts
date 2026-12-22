import { test, expect } from '@playwright/test';
import { expectSummaryFor } from './helpers.js';

test('whole-word operator filters substrings and composes with boolean operators', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:=road')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  const whole = await expectSummaryFor(page, { q: 'album:=road' });
  expect(whole.total).toBe(3);

  await page.goto(`/?q=${encodeURIComponent('album:=roa')}`);
  await expect(page.locator('#empty-state')).toBeVisible();
  await expectSummaryFor(page, { q: 'album:=roa' });

  await page.goto(
    `/?q=${encodeURIComponent('album:=road AND artist:=beatles')}`,
  );
  await expect(page.locator('.album-title')).toHaveText(['Abbey Road']);
  const combined = await expectSummaryFor(page, {
    q: 'album:=road AND artist:=beatles',
  });
  expect(combined.total).toBe(1);

  await page.goto(
    `/?q=${encodeURIComponent('track:=guitar')}&view=tracks`,
  );
  await expect(page.locator('.track-result')).toHaveCount(1);
  await expect(page.locator('.track-result-title')).toHaveText([
    'While My Guitar Gently Weeps',
  ]);
  await expectSummaryFor(page, { q: 'track:=guitar' });
});
