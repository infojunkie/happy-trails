import { expect, test, type Page } from '@playwright/test';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function playlistCard(page: Page, name: string) {
  return page.locator('.playlist-card').filter({
    has: page.locator('.playlist-card-name', {
      hasText: new RegExp(`^${escapeRegExp(name)}$`),
    }),
  });
}

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

async function openPlaylist(page: Page, name: string): Promise<void> {
  await playlistCard(page, name).locator('.playlist-open').click();
  await expect(page.locator('.playlist-hero')).toBeVisible();
  await expect(page.locator('.playlist-title')).toHaveText(name);
}

test('Playlists mode lists shared playlists for guests', async ({ page }) => {
  await page.goto('/?view=playlists');

  await expect(page.locator('#mode-playlists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.locator('.playlist-section-title', { hasText: 'Shared playlists' }),
  ).toBeVisible();
  await expect(page.locator('.playlist-card')).toHaveCount(2);
  await expect(page.locator('.playlist-guest-note')).toContainText(
    'Sign in to see your personal playlists.',
  );
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 2 playlists',
  );
  const card = playlistCard(page, 'Boogie Nite');
  await expect(card.locator('.playlist-card-meta')).toHaveText('Shared');
  await expect(card).not.toContainText(/\d+ tracks/);
});

test('signed-in playlists put personal first and drop on sign-out', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=playlists');

  const sections = page.locator('.playlist-section-title');
  await expect(sections).toHaveCount(3);
  await expect(sections.nth(0)).toContainText('Pinned');
  await expect(sections.nth(1)).toContainText('My playlists');
  await expect(sections.nth(2)).toContainText('Shared playlists');
  await expect(page.locator('.playlist-card')).toHaveCount(4);
  await expect(page.locator('.playlist-guest-note')).toHaveCount(0);
  await expect(playlistCard(page, 'FIXME')).toContainText('Personal');
  await expect(page.locator('#mode-pins')).toBeVisible();

  // A personal smart playlist exposes its translated query; clicking it
  // switches to Tracks mode.
  await openPlaylist(page, 'FIXME CHARACTERS');
  await expect(page.locator('.playlist-query-text')).toHaveText(
    'track:"FIXME"',
  );
  await page.locator('.playlist-query').click();
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue('track:"FIXME"');
  await expect(page.locator('.playlist-view')).toBeHidden();

  await page.locator('#mode-playlists').click();
  await openPlaylist(page, 'FIXME');
  await expect(page.locator('.playlist-badge.personal')).toBeVisible();
  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 3 / 3 tracks · only visible to you',
  );

  // Signing out immediately drops personal playlists and the open detail.
  await page.locator('#session-button').click();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('.playlist-card')).toHaveCount(2);
  await expect(page.locator('.playlist-section-title')).toHaveCount(1);
  await expect(page.locator('.playlist-hero')).toBeHidden();
  await expect(page).not.toHaveURL(/playlist=/);
  await expect(playlistCard(page, 'FIXME')).toHaveCount(0);
});

test('playlist detail shows album-style rows and plays the queue', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=playlists');

  // The card Play action starts the playlist queue.
  await playlistCard(page, 'Boogie Nite').locator('.playlist-play').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('3');
  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title'),
  ).toHaveCount(3);
  await page.locator('#player-queue-toggle').click();

  // The detail view uses album-style rows and its own Play action.
  await openPlaylist(page, 'Boogie Nite');
  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 3 / 3 tracks',
  );
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(3);
  await expect(
    page.locator('.playlist-view .track-title').first(),
  ).toHaveText('Come Together');
  await expect(page.locator('.playlist-view .track-sub').first()).toHaveText(
    'The Beatles',
  );
  await expect(
    page.locator('.playlist-view .track-row-album').first(),
  ).toHaveText('Abbey Road');
  await expect(page.locator('.playlist-view .track-play')).toHaveCount(3);
  await expect(page.locator('.playlist-actions .play-all')).toBeVisible();
  await expect(page.locator('.playlist-query')).toHaveCount(0);
  await expect(page.locator('#result-summary')).toBeHidden();
  await expect(page.locator('#play-all')).toBeHidden();

  await page.locator('.playlist-actions .play-all').click();
  await expect(page.locator('#player-queue-count')).toHaveText('3');
  await page.locator('#player-queue-toggle').click();
  const titles = page.locator('#player-queue-list .player-queue-title');
  await expect(titles).toHaveText([
    'Come Together',
    'Something',
    'Come Together (Take 1)',
  ]);

  await page.locator('.playlist-back').click();
  await expect(page.locator('.playlist-grid').first()).toBeVisible();
  await expect(page.locator('.playlist-hero')).toBeHidden();
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 4 playlists',
  );
});

test('the visible Playlists list refreshes quietly in the background', async ({
  page,
}) => {
  await page.clock.install();
  let refreshRequests = 0;
  await page.route(/\/api\/playlists\?refresh=1$/, async (route) => {
    refreshRequests += 1;
    await route.continue();
  });
  await signIn(page);
  await page.goto('/?view=playlists');
  await expect(page.locator('.playlist-card').first()).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.clock.fastForward(65_000);
  await expect.poll(() => refreshRequests).toBeGreaterThan(0);
});

test('long smart-playlist queries wrap without widening the mobile view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'FIXME CHARACTERS');

  const longQuery =
    '(track:"’" OR album:"’") OR (track:"‘" OR album:"‘") OR (track:"`" OR album:"`") OR (track:"\\\\" OR album:"\\\\")';
  await page.locator('.playlist-query-text').evaluate((element, value) => {
    element.textContent = value;
  }, longQuery);

  const layout = await page.evaluate(() => {
    const text = document.querySelector<HTMLElement>('.playlist-query-text')!;
    const meta = document.querySelector<HTMLElement>('.playlist-meta')!;
    const metaBox = meta.getBoundingClientRect();
    return {
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      metaRight: metaBox.right,
      queryWhiteSpace: getComputedStyle(text).whiteSpace,
      queryHeight: text.getBoundingClientRect().height,
    };
  });
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.viewport);
  expect(layout.metaRight).toBeLessThanOrEqual(layout.viewport);
  expect(layout.queryWhiteSpace).toBe('normal');
  expect(layout.queryHeight).toBeGreaterThan(40);

  // The search dialog still fits the viewport with the long query present.
  await page.keyboard.press('/');
  await expect(page.locator('#search-dialog')).toBeVisible();
  const panel = await page.locator('#search-dialog-panel').boundingBox();
  expect(panel).not.toBeNull();
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
});

test('playlist track rows expose album, artist, composer, and play links', async ({
  page,
}) => {
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Boogie Nite');

  const row = page.locator('.playlist-view .track-row').first();
  await expect(row.locator('.track-title')).toHaveText('Come Together');
  await expect(row.locator('.track-sub .artist-link')).toHaveText([
    'The Beatles',
  ]);
  await expect(row.locator('.track-row-album')).toHaveText('Abbey Road');
  await expect(row.locator('.track-composer')).toContainText('Composer');
  await expect(row.locator('.track-composer .composer-link')).toHaveText([
    'John Lennon',
    'Paul McCartney',
  ]);
  await expect(
    row.locator('.track-actions > .track-duration + .track-play'),
  ).toHaveCount(1);

  // The album name opens the album dialog.
  await row.locator('.track-row-album').click();
  await expect(page.locator('#album-dialog .dialog-title')).toHaveText(
    'Abbey Road',
  );
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();

  // Artist links run their search in Albums mode so results are visible.
  await row.locator('.artist-link', { hasText: 'The Beatles' }).click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'artist:"The Beatles"',
  );

  // Composer links do the same.
  await page.locator('#mode-playlists').click();
  await openPlaylist(page, 'Boogie Nite');
  await page
    .locator('.playlist-view .track-row')
    .first()
    .locator('.composer-link', { hasText: 'John Lennon' })
    .click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'composer:"John Lennon"',
  );
});

test('clicking a playlist album missing from the index shows an error', async ({
  page,
}) => {
  await page.route('**/api/albums/*', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (/^\/api\/albums\/[^/]+$/.test(pathname)) {
      await route.fulfill({
        status: 404,
        json: { error: 'Album not found' },
      });
      return;
    }
    await route.continue();
  });
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Boogie Nite');

  await page.locator('.playlist-view .track-row-album').first().click();
  await expect(page.locator('#error-banner')).toBeVisible();
  await expect(page.locator('#error-text')).toHaveText('Album not found');
  await expect(page.locator('#album-dialog')).toBeHidden();
});

test('playlist tracks paginate with Load more', async ({ page }) => {
  const tracks = ['One', 'Two', 'Three', 'Four'].map((title, index) => ({
    id: `custom_${index + 1}`,
    musicId: index + 1,
    title,
    artist: 'The Beatles',
    artists: ['The Beatles'],
    album: 'Abbey Road',
    albumArtist: 'The Beatles',
    albumKey: 'custom-abbey-road',
    composer: null,
    composers: [],
    genres: [],
    regions: [],
    year: 1969,
    track: index + 1,
    disc: 1,
    duration: 200,
    playable: true,
  }));

  await page.route(/\/api\/playlists\/.*\/tracks(?:\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const limit = Number(url.searchParams.get('limit') ?? '48');
    // Return a short first page regardless of the requested page size.
    const pageSize = 2;
    await route.fulfill({
      json: {
        playlist: {
          id: 'playlist_shared_normal/boogie',
          name: 'Boogie Nite',
          library: 'shared',
          type: 'normal',
        },
        total: tracks.length,
        offset,
        limit,
        tracks: tracks.slice(offset, offset + pageSize),
      },
    });
  });

  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Boogie Nite');

  await expect(page.locator('.playlist-view .track-row')).toHaveCount(2);
  await expect(page.locator('#load-more')).toBeVisible();
  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 2 / 4 tracks',
  );

  await page.locator('#load-more').click();
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(4);
  await expect(page.locator('#load-more')).toBeHidden();
  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 4 / 4 tracks',
  );
});
