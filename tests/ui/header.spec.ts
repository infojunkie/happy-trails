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

test('header wraps instead of overflowing with a long account name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 1180 });
  const login = await page.request.post('/api/session/login', {
    data: {
      username: 'kratib-with-a-very-long-account-name',
      password: 'secret',
    },
  });
  expect(login.ok()).toBeTruthy();
  await page.goto('/');
  await expect(page.locator('#session-button')).toContainText('kratib');

  const layout = await page.evaluate(() => {
    const session = document
      .querySelector<HTMLElement>('#session-button')!
      .getBoundingClientRect();
    const header = document
      .querySelector<HTMLElement>('.site-header')!
      .getBoundingClientRect();
    const controls = document
      .querySelector<HTMLElement>('.header-controls')!
      .getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      headerRight: header.right,
      controlsRight: controls.right,
      sessionLeft: session.left,
      sessionRight: session.right,
      sessionTop: session.top,
      sessionBottom: session.bottom,
      headerBottom: header.bottom,
    };
  });

  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.headerRight).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.controlsRight).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.sessionLeft).toBeGreaterThanOrEqual(0);
  expect(layout.sessionRight).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.sessionTop).toBeGreaterThanOrEqual(0);
  expect(layout.sessionBottom).toBeLessThanOrEqual(layout.headerBottom);
});

test('tablet text inputs stay at 16px to avoid iOS focus zoom', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  await expect(page.locator('.album-card').first()).toBeVisible();

  const expectSixteenPixelInputs = async (): Promise<void> => {
    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLInputElement>('input')]
        .filter((input) => {
          const type = input.getAttribute('type') ?? 'text';
          if (
            [
              'range',
              'radio',
              'checkbox',
              'button',
              'submit',
              'reset',
              'hidden',
            ].includes(type)
          ) {
            return false;
          }
          const rect = input.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })
        .map((input) => ({
          name: input.id || input.className,
          size: Number.parseFloat(getComputedStyle(input).fontSize),
        })),
    );
    expect(sizes.length).toBeGreaterThan(0);
    for (const entry of sizes) {
      expect(entry.size, `${entry.name} font size`).toBeGreaterThanOrEqual(16);
    }
  };

  // Header search field in tablet landscape desktop layout.
  await expectSixteenPixelInputs();

  // Login dialog fields.
  await page.locator('#session-button').click();
  await expect(page.locator('#login-dialog')).toBeVisible();
  await expectSixteenPixelInputs();
  await page.locator('#login-cancel').click();

  // Facet filters.
  await page.locator('#genre-toggle').click();
  await expect(page.locator('#genre-search')).toBeVisible();
  await expectSixteenPixelInputs();

  // Search dialog.
  await page.locator('#search-trigger').click();
  await expect(page.locator('#search-dialog')).toBeVisible();
  await expectSixteenPixelInputs();
});

test.describe('touch login dialog', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test('stays anchored to the top when the viewport shrinks', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.album-card').first()).toBeVisible();
    await page.locator('#session-button').click();
    const dialog = page.locator('#login-dialog');
    await expect(dialog).toBeVisible();

    const before = await dialog.boundingBox();
    expect(before).not.toBeNull();
    // A fixed top offset rather than vertical centering.
    expect(before!.y).toBeGreaterThanOrEqual(20);
    expect(before!.y).toBeLessThanOrEqual(32);

    // Simulate bottom browser UI shrinking the visible viewport. The dialog
    // must not re-center vertically.
    await page.setViewportSize({ width: 820, height: 700 });
    const after = await dialog.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.y).toBeCloseTo(before!.y, 0);
    expect(after!.y + after!.height).toBeLessThanOrEqual(700);
  });
});
