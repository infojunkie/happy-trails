import { expect, test } from '@playwright/test';

test('failed status probes retry quickly and online probes immediately', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  let failStatus = true;
  let statusRequests = 0;
  await page.route(/\/api\/status$/, (route) => {
    statusRequests += 1;
    return failStatus
      ? route.abort('connectionrefused')
      : route.continue();
  });

  // A probe failure schedules a short retry instead of waiting 30 seconds.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => statusRequests).toBeGreaterThanOrEqual(1);
  failStatus = false;
  const beforeRetry = statusRequests;
  await expect
    .poll(() => statusRequests, { timeout: 5_000 })
    .toBeGreaterThan(beforeRetry);

  // A browser online event triggers an immediate probe.
  const beforeOnline = statusRequests;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect
    .poll(() => statusRequests, { timeout: 2_000 })
    .toBeGreaterThan(beforeOnline);
});
