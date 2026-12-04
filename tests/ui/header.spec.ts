import { test, expect } from '@playwright/test';
import { submitSearch } from './helpers.js';

test('error banner lives in the sticky header and stays visible while scrolling', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  await page.evaluate(() => {
    const filler = document.createElement('div');
    filler.style.height = '3000px';
    filler.setAttribute('aria-hidden', 'true');
    document.body.append(filler);
  });

  await page.route('**/api/albums**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/albums') {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated library failure' }),
      });
      return;
    }
    await route.continue();
  });

  await submitSearch(page, 'beat');
  const banner = page.locator('#error-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveText(/Simulated library failure/);
  await expect(banner).toHaveAttribute('role', 'alert');
  await expect(page.locator('.site-header #error-banner')).toHaveCount(1);

  // The sticky header keeps the banner on screen after scrolling.
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect(banner).toBeVisible();

  await page.locator('#dismiss-error').click();
  await expect(banner).toBeHidden();
});
