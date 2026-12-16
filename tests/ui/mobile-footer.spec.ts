import { expect, test } from '@playwright/test';

test('player footer stays pinned to the visible viewport bottom', async ({
  browser,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'mobile viewport emulation is Chromium-only',
  );

  const baseURL = test.info().project.use.baseURL;
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 800, height: 1180 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  try {
    const login = await page.request.post('/api/session/login', {
      data: { username: 'alice', password: 'secret' },
    });
    expect(login.ok()).toBeTruthy();
    await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
    const card = page.locator('.album-card').filter({
      has: page.locator('.album-title', { hasText: /^Abbey Road$/ }),
    });
    await expect(card).toBeVisible();
    await card.locator('.album-play').first().click();

    const footer = page.locator('#player');
    await expect(footer).toBeVisible();
    await expect(page.locator('.player-progress')).toBeVisible();

    // Force the layout viewport to expand like horizontal page overflow did
    // on the tablet, then simulate the browser's viewport resize notification.
    await page.evaluate(() => {
      const wide = document.createElement('div');
      wide.style.cssText = 'width: 2000px; height: 1px;';
      document.body.append(wide);
      window.dispatchEvent(new Event('resize'));
    });

    const layout = await page.evaluate(() => {
      const footerRect = document
        .querySelector<HTMLElement>('#player')!
        .getBoundingClientRect();
      const progressRect = document
        .querySelector<HTMLElement>('.player-progress')!
        .getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportRight = viewport
        ? viewport.offsetLeft + viewport.width
        : window.innerWidth;
      const viewportBottom = viewport
        ? viewport.offsetTop + viewport.height
        : window.innerHeight;
      return {
        innerWidth: window.innerWidth,
        footerLeft: footerRect.left,
        footerRight: footerRect.right,
        footerBottom: footerRect.bottom,
        progressBottom: progressRect.bottom,
        viewportRight,
        viewportBottom,
      };
    });

    expect(layout.innerWidth).toBeGreaterThan(800);
    expect(layout.footerLeft).toBe(0);
    expect(layout.footerRight).toBeCloseTo(layout.viewportRight, 0);
    expect(layout.footerBottom).toBeCloseTo(layout.viewportBottom, 0);
    expect(layout.progressBottom).toBeLessThanOrEqual(layout.viewportBottom);
  } finally {
    await context.close();
  }
});
