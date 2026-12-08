import { test, expect } from '@playwright/test';

test('world map view loads lazily, persists, and is recorded in history', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await expect(page.locator('#album-map .leaflet-container')).toHaveCount(0);

  const mapButton = page.locator('#view-switch button[data-view="map"]');
  await mapButton.click();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();
  await expect(page.locator('#album-grid')).toBeHidden();
  await expect(
    page
      .locator('#album-map .leaflet-overlay-pane path:not([d="M0 0"])')
      .first(),
  ).toBeVisible();
  await expect(mapButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/layout=map/);

  await page.goBack();
  await expect(page.locator('#album-grid')).toBeVisible();
  await expect(page.locator('#album-map-view')).toBeHidden();
  await expect(page).not.toHaveURL(/layout=map/);

  await page.goForward();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();

  await page.reload();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();
  await expect(page.locator('#album-grid')).toBeHidden();

  await page.locator('#view-switch button[data-view="grid"]').click();
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await expect(page.locator('#album-map')).toBeHidden();
});

test('map view keeps Load more and appends the next page', async ({ page }) => {
  await page.route('**/api/albums?*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (Array.isArray(body.albums)) body.total = 50;
    await route.fulfill({ response, json: body });
  });

  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await expect(page.locator('#load-more')).toBeVisible();

  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();
  await expect(page.locator('#load-more')).toBeVisible();

  await page.locator('#load-more').click();
  await expect(page.locator('#load-more')).toBeEnabled();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();
});

test('map pins and unplaced albums open the album dialog', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();

  // A placed pin opens the dialog; Back closes it and returns to the map.
  const pin = page
    .locator('.map-pin-group[aria-label$="1 album"] .map-pin-cover')
    .first();
  await expect(pin).toBeVisible();
  const pinLabel = await pin.getAttribute('aria-label');
  const pinTitle = pinLabel?.match(/^Open (.*) by /)?.[1];
  expect(pinTitle).toBeTruthy();
  await pin.click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#dialog-title')).toHaveText(pinTitle ?? '');
  await page.goBack();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();

  // Unplaced albums list collapses and opens the same dialog.
  await expect(page.locator('#album-unplaced-section')).toBeVisible();
  await expect(page.locator('#album-unplaced-count')).not.toHaveText('0');
  await page.locator('#album-unplaced-toggle').click();
  await expect(page.locator('.album-unplaced-item')).toBeVisible();
  const item = page.locator('.album-unplaced-item').first();
  const itemLabel = await item.getAttribute('aria-label');
  const itemTitle = itemLabel?.match(/^Open (.*) by /)?.[1];
  await item.click();
  await expect(page.locator('#dialog-title')).toHaveText(itemTitle ?? '');
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await page.locator('#album-unplaced-toggle').click();
  await expect(page.locator('#album-unplaced-list')).toBeHidden();
  await page.locator('#album-unplaced-toggle').click();
  await expect(page.locator('#album-unplaced-list')).toBeVisible();

  // Pins are keyboard-activatable.
  await pin.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();

  await page.locator('#view-switch button[data-view="grid"]').click();
  await expect(page.locator('#album-unplaced-section')).toBeHidden();
});

test('map full-screen mode works and exits when an album opens', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();

  const expanded = () =>
    page.evaluate(() => {
      const map = document.getElementById('album-map-view');
      return (
        document.fullscreenElement?.id === 'album-map-view' ||
        map?.classList.contains('is-expanded') === true
      );
    });

  await page.locator('.map-toolbar-button', { hasText: 'Full screen' }).click();
  await expect.poll(expanded).toBe(true);

  await page
    .locator('.map-pin-group[aria-label$="1 album"] .map-pin-cover')
    .first()
    .click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement === null))
    .toBe(true);
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();

  await page.locator('.map-toolbar-button', { hasText: 'Full screen' }).click();
  await expect.poll(expanded).toBe(true);
  await page
    .locator('.map-toolbar-button', { hasText: 'Exit full screen' })
    .click();
  await expect.poll(expanded).toBe(false);
});

test('overflowing locations fan covers and list them in a popup', async ({
  page,
}) => {
  await page.route('**/api/albums?*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (Array.isArray(body.albums) && body.albums.length > 0) {
      const base = body.albums[0];
      body.albums = Array.from({ length: 10 }, (_, index) => ({
        ...base,
        key: `test-${index}`,
        album: `Test Album ${index + 1}`,
        artist: 'Test Artist',
        artists: ['Test Artist'],
        regions: ['Brazil'],
        genres: ['Test'],
      }));
      body.total = 10;
    }
    await route.fulfill({ response, json: body });
  });

  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();

  await expect(page.locator('.map-pin-more').first()).toHaveText('+5');
  await page.locator('.map-pin-more').first().click();
  await expect(page.locator('.map-pin-popup')).toBeVisible();
  await expect(page.locator('.map-pin-list-item')).toHaveCount(10);
  await expect(page.locator('.map-pin-list-title')).toContainText(
    'Brazil · 10 albums',
  );
});

test('map view handles unplaced-only and empty result sets', async ({ page }) => {
  await page.goto(
    `/?q=${encodeURIComponent('album:"abbey road" artist:beatles')}`,
  );
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#album-map-view')).toBeVisible();
  await expect(page.locator('.map-pin-group')).toHaveCount(0);
  await expect(page.locator('#album-map-empty')).toBeVisible();
  await expect(page.locator('#album-unplaced-section')).toBeVisible();
  await expect(page.locator('#album-unplaced-count')).not.toHaveText('0');

  await page.goto(`/?q=${encodeURIComponent('album:zzzz-no-match')}`);
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#empty-state')).toBeVisible();
  await expect(page.locator('#album-unplaced-section')).toBeHidden();
  await expect(page.locator('#album-map-empty')).toBeHidden();
  await expect(page.locator('#load-more')).toBeHidden();
});

test('map assets show a retry action after a failed load', async ({ page }) => {
  let failures = 1;
  await page.route('**/map/places.json', async (route) => {
    if (failures > 0) {
      failures -= 1;
      await route.fulfill({ status: 500, body: 'unavailable' });
      return;
    }
    await route.continue();
  });

  await page.goto('/');
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#album-map .map-status-error')).toBeVisible();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();
});

test('mobile map renders pins and toolbar controls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#view-switch button[data-view="map"]').click();
  await expect(page.locator('#album-map.leaflet-container')).toBeVisible();
  await expect(page.locator('.map-pin-group').first()).toBeVisible();
  await expect(
    page.locator('.map-toolbar-button', { hasText: 'Full screen' }),
  ).toBeVisible();
});

test('region filters restrict multi-region albums to the selected places', async ({
  page,
}) => {
  await page.goto(`/?q=${encodeURIComponent('region:Brazil')}`);
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await page.locator('#view-switch button[data-view="map"]').click();

  const pin = page.locator(
    '.map-pin-cover[aria-label="Open World Sampler by Various Artists"]',
  );
  await expect(pin).toHaveCount(1);
  const group = page.locator('.map-pin-group').filter({ has: pin });
  await expect(group).toHaveAttribute('aria-label', /^Brazil:/);
});
