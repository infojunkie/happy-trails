import { test, expect, type Page } from '@playwright/test';

async function shortSlideshow(
  page: Page,
  options: { intervalMs?: number; pageSize?: number } = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? 250;
  const pageSize = options.pageSize ?? 48;
  const status = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  await page.route('**/api/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...status, coverflowIntervalMs: intervalMs, pageSize }),
    }),
  );
}

async function openFullscreenCoverflow(page: Page): Promise<void> {
  await page.locator('#view-switch button[data-view="coverflow"]').click();
  await expect(page.locator('.cf-root')).toBeVisible();
  await page.locator('#coverflow-fullscreen').click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const wrap = document.querySelector('.album-coverflow-wrap');
        return (
          document.fullscreenElement === wrap ||
          wrap?.classList.contains('is-expanded') === true
        );
      }),
    )
    .toBe(true);
}

function captionTitle(page: Page) {
  return page.locator('.coverflow-caption-title');
}

test('album view switch toggles grid and Cover Flow and is hidden in Tracks', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();

  const gridButton = page.locator('#view-switch button[data-view="grid"]');
  const flowButton = page.locator('#view-switch button[data-view="coverflow"]');
  await expect(gridButton).toHaveAttribute('aria-pressed', 'true');

  await flowButton.click();
  await expect(page.locator('.cf-root')).toBeVisible();
  await expect(page.locator('#album-grid')).toBeHidden();
  await expect(flowButton).toHaveAttribute('aria-pressed', 'true');

  // localStorage keeps the mode across reloads.
  await page.reload();
  await expect(page.locator('.cf-root')).toBeVisible();

  await gridButton.click();
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await expect(page.locator('.cf-root')).toHaveCount(0);

  // The album view switch only belongs to Albums mode.
  await page.locator('#mode-tracks').click();
  await expect(page.locator('#view-switch')).toBeHidden();
  await page.locator('#mode-albums').click();
  await expect(page.locator('#view-switch')).toBeVisible();
});

test('Cover Flow activates albums by click, keyboard, and caption links', async ({
  page,
}) => {
  await page.goto('/');
  await page.locator('#view-switch button[data-view="coverflow"]').click();
  await expect(page.locator('.cf-root')).toBeVisible();

  const firstTitle = await captionTitle(page).textContent();
  await page.locator('.cf-selected .cf-cover').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#dialog-title')).toHaveText(firstTitle ?? '');
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();

  // Keyboard selection opens the next album.
  await page.locator('.cf-viewport').focus();
  await page.keyboard.press('ArrowRight');
  const secondTitle = await captionTitle(page).textContent();
  await page.locator('.cf-viewport').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#dialog-title')).toHaveText(secondTitle ?? '');
  await page.locator('#album-dialog .dialog-close').click();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();

  // The caption title opens the album and the artist link searches.
  await captionTitle(page).click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page.locator('#album-dialog .dialog-close').click();
  await expect
    .poll(() => page.evaluate(() => window.history.state?.album ?? null))
    .toBeNull();
  const artist = page.locator('.coverflow-caption-meta .artist-link').first();
  const artistName = (await artist.textContent())?.trim() ?? '';
  const escapedName = artistName
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"');
  await artist.click();
  await expect(page.locator('#search')).toHaveValue(`artist:"${escapedName}"`);
});

test('full-screen slideshow advances, loads later pages, and loops', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await shortSlideshow(page, { intervalMs: 250, pageSize: 2 });
  await page.goto('/');
  const firstPageResponse = await page.request.get(
    '/api/albums?sort=added&order=desc&limit=2',
  );
  const firstPage = (await firstPageResponse.json()) as {
    albums: Array<{ album: string }>;
  };
  const firstPageTitles = firstPage.albums.map((album) => album.album);
  expect(firstPageTitles).toHaveLength(2);

  await openFullscreenCoverflow(page);
  const initialTitle = (await captionTitle(page).textContent()) ?? '';
  expect(firstPageTitles).toContain(initialTitle);

  // Seeing an album outside the first page proves the next page was fetched;
  // seeing the first title again proves the full query looped.
  const observed = await page.evaluate(
    ({ firstPageTitles: firstPageTitlesInBrowser, initialTitle: initial, timeout }) =>
      new Promise<{ outside: boolean; looped: boolean; titles: string[] }>(
        (resolve) => {
          const titles: string[] = [];
          let last = '';
          let outside = false;
          const start = performance.now();
          const tick = (): void => {
            const title =
              document.querySelector('.coverflow-caption-title')
                ?.textContent ?? '';
            if (title && title !== last) {
              titles.push(title);
              last = title;
              if (!firstPageTitlesInBrowser.includes(title)) outside = true;
            }
            const looped =
              titles.filter((entry) => entry === initial).length >= 2;
            if ((outside && looped) || performance.now() - start > timeout) {
              resolve({ outside, looped, titles });
              return;
            }
            window.setTimeout(tick, 30);
          };
          tick();
        },
      ),
    { firstPageTitles, initialTitle, timeout: 45_000 },
  );

  expect(observed.outside).toBe(true);
  expect(observed.looped).toBe(true);
});

test('overlapping album pages keep unique covers and continue the slideshow', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await shortSlideshow(page, { intervalMs: 200, pageSize: 3 });
  const pages = new Map<number, Array<Record<string, unknown>>>();
  await page.route('**/api/albums?*', async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const limit = Number(url.searchParams.get('limit') ?? '60');
    const response = await route.fetch();
    const json = (await response.json()) as {
      albums: Array<Record<string, unknown>>;
    };
    const previous = pages.get(offset - limit);
    const lastPrevious = previous?.[previous.length - 1];
    if (offset > 0 && lastPrevious && json.albums.length > 0) {
      json.albums = [
        lastPrevious,
        ...json.albums.slice(0, Math.max(0, json.albums.length - 1)),
      ];
    }
    pages.set(offset, json.albums);
    await route.fulfill({ response, json });
  });

  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await page.locator('#view-switch button[data-view="coverflow"]').click();
  await expect(page.locator('.cf-root')).toBeVisible();
  await expect(page.locator('#error-banner')).toBeHidden();

  // Load more returns a page that repeats the previous page's last album.
  await page.locator('#load-more').click();
  await expect(page.locator('#error-banner')).toBeHidden();
  await expect(page.locator('.cf-sr-only')).toContainText('of 5');

  await page.locator('#coverflow-fullscreen').click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const wrap = document.querySelector('.album-coverflow-wrap');
        return (
          document.fullscreenElement === wrap ||
          wrap?.classList.contains('is-expanded') === true
        );
      }),
    )
    .toBe(true);
  // The slideshow prefetches later overlapping pages and keeps advancing.
  await expect
    .poll(
      async () => {
        const text = (await page.locator('.cf-sr-only').textContent()) ?? '';
        const match = /of (\d+)$/.exec(text);
        return Number(match?.[1] ?? 0);
      },
      { timeout: 10_000 },
    )
    .toBeGreaterThan(5);
  await expect(page.locator('#error-banner')).toBeHidden();

  // Dedupe leaves fewer unique albums than the server total. Pagination still
  // exhausts normally instead of retrying forever, and the slideshow loops.
  await expect(page.locator('#load-more')).toBeHidden({ timeout: 10_000 });
  const lastTitle = (await captionTitle(page).textContent()) ?? '';
  await expect
    .poll(async () => (await captionTitle(page).textContent()) ?? '', {
      timeout: 10_000,
    })
    .not.toBe(lastTitle);
  await expect(page.locator('#error-banner')).toBeHidden();
});

test('an invalid cover item reports an error without stopping the slideshow', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await shortSlideshow(page, { intervalMs: 200, pageSize: 3 });
  let mutated = false;
  await page.route('**/api/albums?*', async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const response = await route.fetch();
    const json = (await response.json()) as {
      albums: Array<Record<string, unknown>>;
    };
    if (offset > 0 && !mutated) {
      // Keep the first page valid, then force a validation error on page two.
      mutated = true;
      json.albums = json.albums.map((album, index) =>
        index === 0 ? { ...album, album: '' } : album,
      );
    }
    await route.fulfill({ response, json });
  });

  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await openFullscreenCoverflow(page);
  const initialTitle = (await captionTitle(page).textContent()) ?? '';

  await expect
    .poll(async () => (await captionTitle(page).textContent()) ?? '', {
      timeout: 10_000,
    })
    .not.toBe(initialTitle);
  await expect(page.locator('#error-banner')).toBeVisible();
  await expect(page.locator('.cf-root')).toBeVisible();
});

test('a dialog pauses the slideshow and exiting full screen stops it', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await shortSlideshow(page, { intervalMs: 250 });
  await page.goto('/');
  await openFullscreenCoverflow(page);
  const runningTitle = (await captionTitle(page).textContent()) ?? '';
  await expect
    .poll(async () => (await captionTitle(page).textContent()) ?? '', {
      timeout: 10_000,
    })
    .not.toBe(runningTitle);

  // Opening an album pauses the slideshow.
  await page.locator('.cf-viewport').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#album-dialog')).toBeVisible();
  const pausedTitle = (await captionTitle(page).textContent()) ?? '';
  await page.waitForTimeout(900);
  expect(await captionTitle(page).textContent()).toBe(pausedTitle);

  // Closing the dialog resumes it.
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();
  await expect
    .poll(async () => (await captionTitle(page).textContent()) ?? '', {
      timeout: 10_000,
    })
    .not.toBe(pausedTitle);

  // Exiting full screen stops it.
  await page.locator('#coverflow-fullscreen').click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const wrap = document.querySelector('.album-coverflow-wrap');
        return (
          document.fullscreenElement !== wrap &&
          wrap?.classList.contains('is-expanded') !== true
        );
      }),
    )
    .toBe(true);
  const stoppedTitle = (await captionTitle(page).textContent()) ?? '';
  await page.waitForTimeout(900);
  expect(await captionTitle(page).textContent()).toBe(stoppedTitle);
});
