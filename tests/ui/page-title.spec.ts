import { test, expect, type Page } from '@playwright/test';

/**
 * The dialog hides synchronously on dismiss, while its history entry is
 * consumed asynchronously from the dialog's close event. Wait for that
 * traversal before starting another navigation in the test.
 */
async function expectAlbumHistoryCleared(page: Page): Promise<void> {
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(
        () => !location.pathname.startsWith('/album/') && history.state === null,
      ),
    )
    .toBe(true);
}

test('page title follows search, album dialog, close, and reset', async ({
  page,
}) => {
  const query = 'composer:"George Harrison"';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page).toHaveTitle(`${query} — Happy Trails`);

  const abbey = page.locator('.album-title', { hasText: /^Abbey Road$/ });
  await expect(abbey).toBeVisible();
  await abbey.click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');

  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await expectAlbumHistoryCleared(page);

  // Resetting the full view with the brand resets the title too.
  await page.locator('.brand').click();
  await expect(page).toHaveTitle('Happy Trails');
  await expect(page).toHaveURL(/\/$/);

  // Resetting the search (Clear all) also resets the title.
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  const clearAll = page.locator('[data-clear-filters]');
  await expect(clearAll).toBeVisible();
  await clearAll.click();
  await expect(page).toHaveTitle('Happy Trails');
});

test('Pins mode always shows the Pins page title', async ({ page }) => {
  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto('/?view=pins');
  await expect(page.locator('.pin-card').first()).toBeVisible();
  await expect(page).toHaveTitle('Pins — Happy Trails');

  await page.goto(
    `/?view=pins&q=${encodeURIComponent('album:"kind of blue"')}`,
  );
  await expect(page).toHaveTitle('Pins — Happy Trails');
});

test('clicking the album backdrop restores the underlying title', async ({
  page,
}) => {
  const query = 'composer:"George Harrison"';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');

  // Click outside the centered dialog on the native modal backdrop.
  await page.mouse.click(5, 5);
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await expectAlbumHistoryCleared(page);
});

test('browser tab title resyncs after history traversal closes an album', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'chromium',
    'CDP target title inspection is Chromium-only',
  );
  const cdp = await page.context().newCDPSession(page);
  const query = 'composer:"George Harrison"';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  // Chromium can restore a stale tab title from the history entry while
  // document.title keeps the requested value; verify the browser-side title.
  await expect
    .poll(async () => {
      const { targetInfo } = await cdp.send('Target.getTargetInfo');
      return targetInfo.title;
    })
    .toBe(`${query} — Happy Trails`);
});

test('dismissing the album dialog from the front page restores the title', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page).toHaveTitle('Happy Trails');
  await page.locator('.album-open').first().click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle('Happy Trails');
  await expectAlbumHistoryCleared(page);
});

test('dismissing the album dialog in Tracks mode restores the search title', async ({
  page,
}) => {
  const query = 'composer:"George Harrison"';
  await page.goto(`/?q=${encodeURIComponent(query)}&view=tracks`);
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await page.locator('.track-result-title').first().click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await expectAlbumHistoryCleared(page);
});

test('album title reverts when opened from playlist or pins views', async ({
  page,
}) => {
  const login = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(login.ok()).toBeTruthy();

  await page.goto('/?view=playlists');
  await page
    .locator('.playlist-card')
    .filter({ hasText: 'Boogie Nite' })
    .locator('.playlist-open')
    .click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page).toHaveTitle('Boogie Nite — Happy Trails');

  await page.locator('.playlist-view .track-row-album').first().click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');
  await page.mouse.click(5, 5);
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle('Boogie Nite — Happy Trails');
  await expectAlbumHistoryCleared(page);

  await page.goto('/?view=pins');
  const abbeyPin = page
    .locator('.pin-card')
    .filter({ hasText: 'Abbey Road' })
    .first();
  await expect(abbeyPin).toBeVisible();
  await abbeyPin.locator('.album-open').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');
  await page.mouse.click(5, 5);
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle('Pins — Happy Trails');
  await expectAlbumHistoryCleared(page);
});

test('direct album URL, browser Back, and Escape restore the title', async ({
  page,
}) => {
  const query = 'composer:"George Harrison"';
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');
  const albumUrl = new URL(page.url()).pathname;

  await page.goto(albumUrl);
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page).toHaveTitle('Abbey Road — The Beatles — Happy Trails');
  await page.mouse.click(5, 5);
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle('Happy Trails');
  await expectAlbumHistoryCleared(page);

  // Browser Back from an album opened over a search.
  await page.goto(`/?q=${encodeURIComponent(query)}`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);

  // Escape closes the dialog.
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(`${query} — Happy Trails`);
  await expectAlbumHistoryCleared(page);
});

test('clicking artist and composer links inside the album dialog sets their titles', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page
    .locator('#album-dialog .dialog-artist .artist-link')
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle('artist:"The Beatles" — Happy Trails');

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await page.locator('.album-title', { hasText: /^Abbey Road$/ }).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page
    .locator('#album-dialog .dialog-body .composer-link')
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page).toHaveTitle(
    'composer:"John Lennon" — Happy Trails',
  );
});
