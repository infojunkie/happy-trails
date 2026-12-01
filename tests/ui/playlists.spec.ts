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

test('Playlists mode lists shared playlists for guests without counts', async ({
  page,
}) => {
  await page.goto('/?view=playlists');

  await expect(page.locator('#mode-playlists')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.playlist-section')).toHaveCount(1);
  await expect(
    page.locator('.playlist-section-title', { hasText: 'Shared playlists' }),
  ).toBeVisible();
  await expect(page.locator('.playlist-card')).toHaveCount(2);
  await expect(page.locator('.playlist-guest-note')).toContainText(
    'Sign in to see your personal playlists.',
  );
  await expect(playlistCard(page, 'Boogie Nite')).toBeVisible();
  await expect(playlistCard(page, 'Versions - Bob Dylan')).toBeVisible();
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 2 playlists',
  );
  await expect(page.locator('.facets')).toBeHidden();
  await expect(page.locator('#search-trigger')).toBeHidden();
  await expect(page.locator('#mode-pins')).toBeHidden();

  // Cards only name the playlist and its ownership until it is opened.
  const card = playlistCard(page, 'Boogie Nite');
  await expect(card.locator('.playlist-card-meta')).toHaveText('Shared');
  await expect(card).not.toContainText(/\d+ tracks/);
  await expect(page.locator('.playlist-badge')).toHaveCount(0);
});

test('shared playlist detail uses album-style rows and a Play action', async ({
  page,
}) => {
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Boogie Nite');

  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 3 / 3 tracks',
  );
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(3);
  await expect(page.locator('.playlist-view .track-title').first()).toHaveText(
    'Come Together',
  );
  await expect(page.locator('.playlist-view .track-sub').first()).toHaveText(
    'The Beatles · Abbey Road',
  );
  await expect(page.locator('.playlist-view .track-play')).toHaveCount(3);
  await expect(page.locator('.playlist-actions .play-all')).toBeVisible();
  await expect(page.locator('.playlist-query')).toHaveCount(0);
  await expect(page.locator('#load-more')).toBeHidden();
  await expect(page.locator('#result-summary')).toBeHidden();
  await expect(page.locator('#play-all')).toBeHidden();

  await page.locator('.playlist-back').click();
  await expect(page.locator('.playlist-grid')).toBeVisible();
  await expect(page.locator('.playlist-hero')).toBeHidden();
  await expect(page.locator('#result-summary')).toBeVisible();
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 2 playlists',
  );
});

test('shared smart playlists expose a clickable translated query', async ({
  page,
}) => {
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Versions - Bob Dylan');

  const query = 'composer:"Bob Dylan" AND NOT(artist:"Bob Dylan")';
  await expect(page.locator('.playlist-query-text')).toHaveText(query);
  await expect(page.locator('.playlist-query')).not.toContainText('Query');

  await page.locator('.playlist-query').click();
  await expect(page.locator('#mode-tracks')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(query);
  await expect(page.locator('#search-trigger')).toBeVisible();
  await expect(page.locator('.playlist-view')).toBeHidden();
});

test('signed-in users see personal playlists first and shared smart queries', async ({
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
  await expect(playlistCard(page, 'Boogie Nite')).toHaveCount(1);
  await expect(page.locator('.playlist-guest-note')).toHaveCount(0);
  await expect(playlistCard(page, 'FIXME')).toContainText('Personal');
  await expect(page.locator('#result-summary')).toHaveText(
    'Showing 4 playlists',
  );
  await expect(page.locator('#mode-pins')).toBeVisible();

  // Personal smart definitions are not exposed yet.
  await openPlaylist(page, 'FIXME CHARACTERS');
  await expect(page.locator('.playlist-query')).toHaveCount(0);
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(3);

  await page.locator('.playlist-back').click();
  await openPlaylist(page, 'FIXME');
  await expect(page.locator('.playlist-badge.personal')).toBeVisible();
  await expect(page.locator('.playlist-meta')).toHaveText(
    'Showing 3 / 3 tracks · only visible to you',
  );
  await expect(page.locator('.playlist-actions .play-all')).toBeVisible();
});

test('signing out immediately drops personal playlists from the view', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'FIXME');
  await expect(page.locator('.playlist-badge.personal')).toBeVisible();

  await page.locator('#session-button').click();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('.playlist-card')).toHaveCount(2);
  await expect(page.locator('.playlist-section-title')).toHaveCount(1);
  await expect(page.locator('.playlist-hero')).toBeHidden();
  await expect(page).not.toHaveURL(/playlist=/);
  await expect(page.locator('body')).not.toContainText('FIXME');
});

test('playlist cards have a Play action that starts the queue', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=playlists');
  const card = playlistCard(page, 'Boogie Nite');
  await expect(card.locator('.playlist-play')).toBeVisible();

  await card.locator('.playlist-play').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('3');
});

test('Play queues the playlist with the playlist as its refill source', async ({
  page,
}) => {
  await signIn(page);
  await page.goto('/?view=playlists');
  await openPlaylist(page, 'Boogie Nite');

  await page.locator('.playlist-actions .play-all').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('3');

  await page.locator('#player-queue-toggle').click();
  const titles = page.locator('#player-queue-list .player-queue-title');
  await expect(titles).toHaveCount(3);
  await expect(titles.nth(0)).toHaveText('Come Together');
  await expect(titles.nth(1)).toHaveText('Something');
  await expect(titles.nth(2)).toHaveText('Come Together (Take 1)');
});

test('the Pinned section is hidden when there are no pinned playlists', async ({
  page,
}) => {
  await page.route('**/api/playlists', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { pinned?: unknown };
    body.pinned = [];
    await route.fulfill({ response, json: body });
  });
  await signIn(page);
  await page.goto('/?view=playlists');

  const sections = page.locator('.playlist-section-title');
  await expect(sections).toHaveCount(2);
  await expect(sections.nth(0)).toContainText('My playlists');
  await expect(sections.nth(1)).toContainText('Shared playlists');
  await expect(playlistCard(page, 'Boogie Nite')).toHaveCount(1);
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

test('playlist tracks paginate with Load more', async ({ page }) => {
  const tracks = ['One', 'Two', 'Three', 'Four'].map((title, index) => ({
    id: `custom_${index + 1}`,
    musicId: index + 1,
    title,
    artist: 'The Beatles',
    album: 'Abbey Road',
    albumArtist: 'The Beatles',
    albumKey: 'custom-abbey-road',
    composer: null,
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

  // The list is short enough that the first response is not a full page.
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
