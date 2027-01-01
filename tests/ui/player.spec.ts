import { test, expect, type Page } from '@playwright/test';
import { openSearch, submitSearch } from './helpers.js';

// expectPlaying gives audio playback up to 30s to start; leave room for test
// setup and WebKit's slower media startup so that poll can use its full budget.
test.describe.configure({ timeout: 60_000 });

const WAV_SECONDS = 120;
const WAV_RATE = 8_000;

/**
 * A small, valid mono WAV so the browser has real audio to play. It is
 * intentionally silent (all-zero PCM): the tests assert the media clock and
 * UI, not audible output, and this keeps local WebKit/headed runs quiet.
 */
function wavBuffer(seconds = WAV_SECONDS): Buffer {
  const samples = Math.round(seconds * WAV_RATE);
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(WAV_RATE, 24);
  buffer.writeUInt32LE(WAV_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  return buffer;
}

/** Serve the audio proxy with a valid WAV, including Range support. */
async function routeAudio(page: Page, seconds = WAV_SECONDS): Promise<void> {
  const body = wavBuffer(seconds);
  await page.route('**/api/stream/**', async (route) => {
    const request = route.request();
    const headers = {
      'content-type': 'audio/wav',
      'accept-ranges': 'bytes',
    };
    if (request.method() === 'HEAD') {
      await route.fulfill({
        status: 200,
        headers: { ...headers, 'content-length': String(body.length) },
      });
      return;
    }

    const range = request.headers()['range'];
    if (!range) {
      await route.fulfill({
        status: 200,
        headers: { ...headers, 'content-length': String(body.length) },
        body,
      });
      return;
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      await route.fulfill({ status: 416, headers });
      return;
    }
    const startRaw = match[1] ?? '';
    const endRaw = match[2] ?? '';
    let start = startRaw ? Number(startRaw) : 0;
    let end = endRaw ? Number(endRaw) : body.length - 1;
    if (!startRaw && endRaw) {
      start = Math.max(0, body.length - Number(endRaw));
      end = body.length - 1;
    }
    if (start >= body.length) {
      await route.fulfill({
        status: 416,
        headers: { ...headers, 'content-range': `bytes */${body.length}` },
      });
      return;
    }
    end = Math.min(end, body.length - 1);
    const chunk = body.subarray(start, end + 1);
    await route.fulfill({
      status: 206,
      headers: {
        ...headers,
        'content-length': String(chunk.length),
        'content-range': `bytes ${start}-${end}/${body.length}`,
      },
      body: chunk,
    });
  });
}

async function routeCover(page: Page): Promise<void> {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">' +
    '<rect width="600" height="600" fill="#3b5bdb"/></svg>';
  await page.route(
    /\/api\/albums\/[^/]+\/cover(?:\/original)?$/,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: svg,
      }),
  );
}

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

function albumCard(page: Page, title: string) {
  return page
    .locator('.album-card')
    .filter({
      has: page.locator('.album-title', { hasText: new RegExp(`^${title}$`) }),
    });
}

async function openAbbeyRoad(page: Page): Promise<void> {
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#album-dialog .track-row').first()).toBeVisible();
}

async function expectPlaying(page: Page, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      async () => {
        if (await audioPlaying(page)) return true;
        const toggle = page.locator('#player-toggle');
        if (
          (await toggle.isVisible().catch(() => false)) &&
          (await toggle.isEnabled().catch(() => false))
        ) {
          const label = await toggle.getAttribute('aria-label');
          if (label === 'Play') {
            await toggle.click({ timeout: 1_000 }).catch(() => {});
          } else {
            const stalled = await page.evaluate(() => {
              const audio = document.querySelector<HTMLAudioElement>(
                '#player-audio audio[data-player-current="true"]',
              );
              return audio !== null && audio.paused;
            });
            if (stalled) {
              await toggle.click({ timeout: 1_000 }).catch(() => {});
            }
          }
        }
        return false;
      },
      { timeout },
    )
    .toBe(true);
}

async function audioPlaying(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLAudioElement>('#player-audio audio')].some(
      (audio) => !audio.paused && audio.currentTime > 0,
    ),
  );
}

async function audioState(page: Page): Promise<{
  volume: number | null;
  muted: boolean | null;
  currentTime: number | null;
}> {
  return page.evaluate(() => {
    const audio = document.querySelector<HTMLAudioElement>(
      '#player-audio audio[data-player-current]',
    );
    return {
      volume: audio ? audio.volume : null,
      muted: audio ? audio.muted : null,
      currentTime: audio ? audio.currentTime : null,
    };
  });
}

async function blurActiveElement(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

interface WakeLockCalls {
  requests: number;
  releases: number;
  lastType: string | null;
}

/** Install a fake Screen Wake Lock implementation before the app loads. */
async function installWakeLockMock(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const calls: {
      requests: number;
      releases: number;
      lastType: string | null;
    } = { requests: 0, releases: 0, lastType: null };
    (window as unknown as { __wakeLockCalls: typeof calls }).__wakeLockCalls =
      calls;
    Object.defineProperty(Navigator.prototype, 'wakeLock', {
      configurable: true,
      get() {
        return {
          request: async (type: string) => {
            calls.requests += 1;
            calls.lastType = type;
            return new (class extends EventTarget {
              released = false;
              async release(): Promise<void> {
                if (this.released) return;
                this.released = true;
                calls.releases += 1;
                this.dispatchEvent(new Event('release'));
              }
            })();
          },
        };
      },
    });
  });
}

async function wakeLockCalls(page: Page): Promise<WakeLockCalls> {
  return page.evaluate(
    () =>
      (window as unknown as { __wakeLockCalls: WakeLockCalls }).__wakeLockCalls,
  );
}

test('Play all queues the full result set in Tracks and Albums modes', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  const requests: URL[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/playback/tracks')) {
      requests.push(new URL(request.url()));
    }
  });

  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  const firstTitle = await page
    .locator('.track-result-title')
    .first()
    .innerText();

  await page.locator('#play-all').click();
  await expect(page.locator('#player-title')).toHaveText(firstTitle);
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expect
    .poll(() =>
      page.evaluate(() =>
        (localStorage.getItem('happy-trails.player') ?? '').includes('"source"'),
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      requests.some((request) => request.searchParams.get('mode') === 'tracks'),
    )
    .toBe(true);

  // Albums mode queues every track of the matching albums.
  await page.locator('#mode-albums').click();
  await submitSearch(page, 'artist:"the beatles"');
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('20');
  await expect
    .poll(() =>
      requests.some((request) => request.searchParams.get('mode') === 'albums'),
    )
    .toBe(true);

  await page.locator('#player-queue-toggle').click();
  const titles = page.locator('#player-queue-list .player-queue-title');
  await expect(titles).toHaveCount(20);
  await expect(titles.first()).toHaveText('Come Together');
});

test('Play all refills from the original query; another Play action replaces the source', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signIn(page);
  await routeAudio(page);
  const requests: URL[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/playback/tracks')) {
      requests.push(new URL(request.url()));
    }
  });

  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  const before = await page
    .locator('#player-queue-list .player-queue-title')
    .allTextContents();
  expect(before).toHaveLength(48);

  // Changing the visible query must not change the playing source.
  await submitSearch(page, 'track:"so what"');
  await expect(page.locator('#result-summary')).toContainText('tracks');
  await blurActiveElement(page);

  for (let index = 0; index < 36; index += 1) {
    await page.keyboard.press('Shift+ArrowRight');
  }

  await expect
    .poll(() =>
      requests.some((request) => request.searchParams.get('offset') === '48'),
    )
    .toBe(true);
  const refill = requests.find(
    (request) => request.searchParams.get('offset') === '48',
  );
  expect(refill?.searchParams.get('mode')).toBe('tracks');
  expect(refill?.searchParams.get('q')).toBeNull();

  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expect(
    page.locator('#player-queue-list .player-queue-title').first(),
  ).toHaveText(before[36] ?? '');
  await expect(page.locator('#player-title')).toHaveText(before[36] ?? '');

  // Starting an album replaces the Play all source with an album source.
  await page.locator('#mode-albums').click();
  await submitSearch(page, 'album:"abbey road"');
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem('happy-trails.player');
        if (!raw) return null;
        const source = JSON.parse(raw).source as
          | { descriptor?: { albumKey?: string } }
          | undefined;
        return source?.descriptor?.albumKey ?? null;
      }),
    )
    .not.toBeNull();
});

test('Play controls are visible while signed out and continue after sign-in', async ({
  page,
}) => {
  await routeAudio(page);
  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  await expect(page.locator('#play-all')).toBeVisible();

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-play').click();

  await expect(page.locator('#login-dialog')).toBeVisible();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();

  await expect(page.locator('#login-dialog')).toBeHidden();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expectPlaying(page);
});

test('album Play streams through the footer player with working transport', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);

  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-play').click();

  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-subtitle')).toContainText('The Beatles');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expectPlaying(page);
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );

  // Seeking updates the elapsed and remaining labels.
  const seek = page.locator('#player-seek');
  await seek.evaluate((input: HTMLInputElement) => {
    input.value = '12';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#player-elapsed')).toHaveText('0:12');
  await expect(page.locator('#player-remaining')).toContainText('-');

  // The transport toggles the real audio element.
  await page.locator('#player-toggle').click();
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect.poll(() => audioPlaying(page)).toBe(false);
  await page.locator('#player-toggle').click();
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
  await expectPlaying(page);

  // Volume and mute update the current audio element.
  await page.locator('#player-volume').evaluate((input: HTMLInputElement) => {
    input.value = '0.4';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect.poll(async () => (await audioState(page)).volume).toBeCloseTo(
    0.4,
    2,
  );
  await page.locator('#player-mute').click();
  await expect(page.locator('#player-mute')).toHaveAttribute(
    'aria-label',
    'Unmute',
  );
  await expect.poll(async () => (await audioState(page)).muted).toBe(true);
  await page.locator('#player-mute').click();
  await expect(page.locator('#player-mute')).toHaveAttribute(
    'aria-label',
    'Mute',
  );
  await expect.poll(async () => (await audioState(page)).muted).toBe(false);
  await expect
    .poll(async () => (await audioState(page)).volume)
    .toBeCloseTo(0.4, 2);
});

test('player footer artist and album names are links; the queue stays plain', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);

  const subtitleLinks = page.locator('#player-subtitle .player-link');
  await expect(subtitleLinks).toHaveText(['The Beatles', 'Abbey Road']);
  await expect
    .poll(() =>
      page
        .locator('#player-subtitle')
        .evaluate((element) =>
          (element as HTMLElement).innerText.replaceAll('\n', ''),
        ),
    )
    .toBe('The Beatles · Abbey Road');

  // Queue rows stay plain text with no links.
  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-artist').first(),
  ).toHaveText('The Beatles');
  await expect(page.locator('#player-queue-list .player-link')).toHaveCount(0);
  await page.locator('#player-queue-toggle').click();

  // Album opens the album dialog.
  await page
    .locator('#player-subtitle .player-link', { hasText: 'Abbey Road' })
    .click();
  await expect(page.locator('#album-dialog .dialog-title')).toHaveText(
    'Abbey Road',
  );
  await page.locator('#album-dialog .dialog-close').click();
  await expect(page.locator('#album-dialog')).toBeHidden();

  // Artist runs the artist search in the current mode.
  await page
    .locator('#player-subtitle .player-link', { hasText: 'The Beatles' })
    .click();
  await expect(page.locator('#mode-albums')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#search-trigger')).toHaveValue(
    'artist:"The Beatles"',
  );

  // Multi-artist credits produce one clickable link per parsed artist.
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await card.locator('.album-title').click();
  const guitar = page
    .locator('#album-dialog .track-row', { hasText: 'While My Guitar Gently Weeps' })
    .first();
  await guitar.locator('.track-play').click();
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(page.locator('#player-subtitle .player-link')).toHaveText([
    'The Beatles',
    'Eric Clapton',
    'Abbey Road',
  ]);
  await expect
    .poll(() =>
      page
        .locator('#player-subtitle')
        .evaluate((element) =>
          (element as HTMLElement).innerText.replaceAll('\n', ''),
        ),
    )
    .toBe('The Beatles feat. Eric Clapton · Abbey Road');
});

test('resuming after a pause rewinds two seconds', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await expect
    .poll(async () => (await audioState(page)).currentTime ?? 0)
    .toBeGreaterThan(0.5);

  await page.evaluate(() => {
    for (const audio of document.querySelectorAll<HTMLAudioElement>(
      '#player-audio audio',
    )) {
      audio.pause();
    }
  });
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );

  const pausedAt = await page.evaluate(() => {
    const audio = document.querySelector<HTMLAudioElement>(
      '#player-audio audio[data-player-current]',
    );
    if (!audio) return 0;
    audio.currentTime = 12;
    return audio.currentTime;
  });

  const resumedAt = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#player-toggle')?.click();
    const audio = document.querySelector<HTMLAudioElement>(
      '#player-audio audio[data-player-current]',
    );
    return audio?.currentTime ?? 0;
  });
  expect(pausedAt).toBeGreaterThanOrEqual(11);
  expect(resumedAt).toBeGreaterThanOrEqual(Math.max(0, pausedAt - 2.5));
  expect(resumedAt).toBeLessThanOrEqual(Math.max(0, pausedAt - 1.5));
});

test('player keyboard shortcuts work and stay out of the search field', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);

  await blurActiveElement(page);
  await page.keyboard.press('Space');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await page.keyboard.press('Space');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );

  const beforeSeek = (await audioState(page)).currentTime ?? 0;
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => (await audioState(page)).currentTime ?? 0)
    .toBeGreaterThan(beforeSeek + 3);

  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('#player-title')).toHaveText('Something');

  await page.keyboard.press('m');
  await expect.poll(async () => (await audioState(page)).muted).toBe(true);
  await page.keyboard.press('m');
  await expect.poll(async () => (await audioState(page)).muted).toBe(false);

  await page.keyboard.press('r');
  await expect
    .poll(async () => (await audioState(page)).currentTime ?? 99)
    .toBeLessThan(2);

  // Typing in the search dialog must not trigger the player shortcuts.
  const input = await openSearch(page);
  await input.fill('beatles');
  await input.press('Space');
  await expect(input).toHaveValue('beatles ');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
});

test('track Play starts the album queue at the clicked track and keeps the dialog open', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await openAbbeyRoad(page);

  const something = page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Something$/ }) })
    .first();
  await something.locator('.track-play').click();

  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Something');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  const toast = page.locator('#toast');
  await expect(toast).toHaveText('Playing album “Abbey Road”');
  await expect(toast).toBeVisible();
  // The popover sits in the top layer, above the open modal dialog.
  await expect
    .poll(() => toast.evaluate((node) => node.matches(':popover-open')))
    .toBe(true);
  await expectPlaying(page);

  // The confirmation is transient and clears itself.
  await expect(toast).toBeHidden({ timeout: 6_000 });

  await page.locator('#album-dialog .dialog-close').click();
  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title'),
  ).toHaveText([
    'Come Together',
    'Something',
    'While My Guitar Gently Weeps',
    "Maxwell's Silver Hammer",
    'Come Together (Take 1)',
  ]);
  await expect(
    page.locator(
      '#player-queue-list .player-queue-item[aria-current="true"] .player-queue-title',
    ),
  ).toHaveText('Something');
});

test('track Play while paused replaces the queue and starts playing', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expectPlaying(page);

  await page.locator('#player-toggle').click();
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect.poll(() => audioPlaying(page)).toBe(false);

  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Something$/ }) })
    .first()
    .locator('.track-play')
    .click();

  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expect(page.locator('#player-title')).toHaveText('Something');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
  await expect(page.locator('#toast')).toHaveText('Playing album “Abbey Road”');
  await expectPlaying(page);
});

test('track Play in the album dialog replaces the queue at the clicked track', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expect(page.locator('#toast')).toHaveText(
    'Playing album “Abbey Road”',
  );
  await expectPlaying(page);

  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Something$/ }) })
    .first()
    .locator('.track-play')
    .click();

  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expect(page.locator('#player-title')).toHaveText('Something');
  await expect(page.locator('#toast')).toHaveText('Playing album “Abbey Road”');
  await expectPlaying(page);
});

test('track Play in track results replaces the queue and starts from the clicked track', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  const firstTitle = await page
    .locator('.track-result-title')
    .first()
    .innerText();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-title')).toHaveText(firstTitle);
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expect(page.locator('#toast')).toHaveText('Playing all tracks');
  await expectPlaying(page);

  const secondTitle = await page
    .locator('.track-result-title')
    .nth(1)
    .innerText();
  await page.locator('.track-result .track-play').nth(1).click();
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expect(page.locator('#player-title')).toHaveText(secondTitle);
  await expect(page.locator('#toast')).toHaveText('Playing all tracks');
  await expectPlaying(page);
});

test('track Play beyond the first page of track results uses the clicked page', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  const playbackRequests: URL[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/playback/tracks')) {
      playbackRequests.push(new URL(request.url()));
    }
  });

  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  await page.locator('#load-more').click();
  await expect(page.locator('.track-result')).toHaveCount(96);

  const pageTwoFirstTitle = await page
    .locator('.track-result-title')
    .nth(48)
    .innerText();
  const clickedTitle = await page
    .locator('.track-result-title')
    .nth(50)
    .innerText();
  await page.locator('.track-result .track-play').nth(50).click();

  await expect(page.locator('#player-title')).toHaveText(clickedTitle);
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expect(page.locator('#toast')).toHaveText('Playing all tracks');
  await expectPlaying(page);
  await expect
    .poll(() =>
      playbackRequests.some(
        (request) =>
          request.searchParams.get('mode') === 'tracks' &&
          request.searchParams.get('offset') === '48' &&
          request.searchParams.get('limit') === '48',
      ),
    )
    .toBe(true);

  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title').first(),
  ).toHaveText(pageTwoFirstTitle);
  await expect(
    page.locator(
      '#player-queue-list .player-queue-item[aria-current="true"] .player-queue-title',
    ),
  ).toHaveText(clickedTitle);
});

test('track Play in a playlist replaces the queue and starts from the clicked track', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto('/?view=playlists');
  const card = page.locator('.playlist-card', { hasText: 'Boogie Nite' }).first();
  await expect(card).toBeVisible();
  await card.locator('.playlist-play').click();
  await expect(page.locator('#player-queue-count')).toHaveText('3');
  await expect(page.locator('#toast')).toHaveText(
    'Playing playlist “Boogie Nite”',
  );
  await expectPlaying(page);

  await card.locator('.playlist-open').click();
  await expect(page.locator('.playlist-view .track-play').first()).toBeVisible();
  await page.locator('.playlist-view .track-play').nth(1).click();
  await expect(page.locator('#player-queue-count')).toHaveText('3');
  await expect(page.locator('#player-title')).toHaveText('Something');
  await expect(page.locator('#toast')).toHaveText(
    'Playing playlist “Boogie Nite”',
  );
  await expectPlaying(page);
});

test('track Play in a filtered album queues only the matching tracks', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(
    `/?q=${encodeURIComponent('composer:"George Harrison"')}`,
  );
  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#album-dialog .track-title')).toHaveText([
    'Something',
    'While My Guitar Gently Weeps',
  ]);

  await page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^While My Guitar/ }) })
    .locator('.track-play')
    .click();

  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('2');
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(page.locator('#toast')).toHaveText('Playing album “Abbey Road”');
  await expectPlaying(page);

  await page.locator('#album-dialog .dialog-close').click();
  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title'),
  ).toHaveText(['Something', 'While My Guitar Gently Weeps']);
});

test('album Play and track Play use page-size windows', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  const tracks = Array.from({ length: 60 }, (_value, index) => ({
    id: 5000 + index,
    title: `Track ${index + 1}`,
    artist: 'The Beatles',
    artists: ['The Beatles'],
    albumArtist: 'The Beatles',
    composer: null,
    composers: [],
    matches: true,
    genre: 'Rock',
    genres: ['Rock'],
    regions: [],
    year: 1969,
    track: index + 1,
    disc: 1,
    duration: 200,
    bitrate: 320000,
    frequency: 44100,
    playable: true,
  }));
  await page.route(/\/api\/albums\/[^/]+\/tracks(?:\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        album: 'Abbey Road',
        artist: 'The Beatles',
        tracks,
      },
    }),
  );

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Track 1');
  await expect(page.locator('#player-queue-count')).toHaveText('48');

  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expect(page.locator('#album-dialog .track-row')).toHaveCount(60);
  await page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Track 51$/ }) })
    .locator('.track-play')
    .click();

  await expect(page.locator('#player-title')).toHaveText('Track 51');
  await expect(page.locator('#player-queue-count')).toHaveText('12');

  await page.locator('#album-dialog .dialog-close').click();
  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title').first(),
  ).toHaveText('Track 49');
  await expect(
    page.locator(
      '#player-queue-list .player-queue-item[aria-current="true"] .player-queue-title',
    ),
  ).toHaveText('Track 51');
});

test('track Play in a paged playlist skips unindexed rows and starts on its page', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  const tracks = Array.from({ length: 60 }, (_value, index) => ({
    id: `music_${index + 1}`,
    musicId: index === 49 ? null : 6000 + index,
    title: `Track ${index + 1}`,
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
  const playlist = {
    id: 'playlist_shared_normal/boogie',
    name: 'Boogie Nite',
    library: 'shared',
    type: 'normal',
  };
  const requests: URL[] = [];
  await page.route(/\/api\/playlists\/.*\/tracks(?:\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const offset = Number(url.searchParams.get('offset') ?? '0');
    const limit = Number(url.searchParams.get('limit') ?? '48');
    return route.fulfill({
      json: {
        playlist,
        total: tracks.length,
        offset,
        limit,
        tracks: tracks.slice(offset, offset + limit),
      },
    });
  });

  await page.goto('/?view=playlists');
  const card = page.locator('.playlist-card', { hasText: 'Boogie Nite' }).first();
  await expect(card).toBeVisible();
  await card.locator('.playlist-open').click();
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(48);
  await page.locator('#load-more').click();
  await expect(page.locator('.playlist-view .track-row')).toHaveCount(60);

  const target = page
    .locator('.playlist-view .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Track 51$/ }) });
  await target.locator('.track-play').click();

  await expect(page.locator('#player-title')).toHaveText('Track 51');
  await expect(page.locator('#player-queue-count')).toHaveText('11');
  await expect(page.locator('#toast')).toHaveText(
    'Playing playlist “Boogie Nite”',
  );
  await expectPlaying(page);
  await expect
    .poll(() =>
      requests.some(
        (request) =>
          request.searchParams.get('offset') === '48' &&
          request.searchParams.get('limit') === '48',
      ),
    )
    .toBe(true);

  await page.locator('#player-queue-toggle').click();
  await expect(
    page.locator('#player-queue-list .player-queue-title').first(),
  ).toHaveText('Track 49');
  await expect(
    page.locator(
      '#player-queue-list .player-queue-item[aria-current="true"] .player-queue-title',
    ),
  ).toHaveText('Track 51');
});

test('queue changes keep an open play queue panel visible', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto('/?view=tracks');
  await expect(page.locator('.track-result').first()).toBeVisible();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await expectPlaying(page);
  await page.locator('#player-queue-toggle').click();
  const panel = page.locator('#player-queue-panel');
  await expect(panel).toBeVisible();

  // Replacing the queue from a track result keeps the panel open.
  await page
    .locator('.track-result')
    .first()
    .evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await page.locator('.track-result .track-play').first().click();
  await expect(panel).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('48');

  // Resetting the queue with Play all keeps it open too.
  await page.locator('#play-all').click();
  await expect(panel).toBeVisible();
  await expect(page.locator('#player-queue-count')).toHaveText('48');
});

test('the queue supports selection, reorder, and removal', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expectPlaying(page);

  await page.locator('#player-queue-toggle').click();
  const panel = page.locator('#player-queue-panel');
  await expect(panel).toBeVisible();
  await expect(
    page.locator('#player-queue-list .player-queue-title'),
  ).toHaveText([
    'Come Together',
    'Something',
    'While My Guitar Gently Weeps',
    "Maxwell's Silver Hammer",
    'Come Together (Take 1)',
  ]);

  // Move the playing item down one slot.
  const playing = page
    .locator('#player-queue-list .player-queue-item')
    .filter({
      has: page.locator('.player-queue-title', { hasText: /^Come Together$/ }),
    })
    .first();
  await playing.hover();
  await playing.locator('.player-queue-move').nth(1).click();
  await expect(
    page.locator('#player-queue-list .player-queue-title').first(),
  ).toHaveText('Something');

  // Removing the playing item advances to the item after it.
  await playing.hover();
  await playing.locator('.player-queue-remove').click();
  await expect(
    page.locator('#player-queue-list .player-queue-item'),
  ).toHaveCount(4);
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );

  // Selecting a queued track keeps the panel open.
  const takeOne = page
    .locator('#player-queue-list .player-queue-item')
    .filter({
      has: page.locator('.player-queue-title', {
        hasText: /^Come Together \(Take 1\)$/,
      }),
    })
    .first();
  await takeOne.locator('.player-queue-track').click();
  await expect(page.locator('#player-title')).toHaveText(
    'Come Together (Take 1)',
  );
  await expect(panel).toBeVisible();
});

test('the play queue keeps the playing row in view', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);

  // A fixed-size album queue exercises clamping and centering.
  await page.goto(`/?q=${encodeURIComponent('artist:"the beatles"')}`);
  await expect(page.locator('.album-card').first()).toBeVisible();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-queue-count')).toHaveText('20');
  await page.locator('#player-queue-toggle').click();
  const list = page.locator('#player-queue-list');
  const items = list.locator('.player-queue-item');
  await expect(items).toHaveCount(20);

  const centerOffset = () =>
    list.evaluate((el) => {
      const row = el.querySelector('.player-queue-item[aria-current="true"]');
      if (!row) return Number.POSITIVE_INFINITY;
      const listRect = el.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      return Math.abs(
        rowRect.top +
          rowRect.height / 2 -
          (listRect.top + listRect.height / 2),
      );
    });

  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);

  const middle = items.nth(9);
  const middleTitle = await middle.locator('.player-queue-title').innerText();
  await middle.locator('.player-queue-track').click();
  await expect(page.locator('#player-title')).toHaveText(middleTitle);
  await expect.poll(centerOffset).toBeLessThanOrEqual(2);

  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await page.locator('#player-queue-toggle').click();
  await expect(page.locator('#player-queue-panel')).toBeHidden();
  await page.locator('#player-queue-toggle').click();
  await expect.poll(centerOffset).toBeLessThanOrEqual(2);

  await items.last().locator('.player-queue-track').click();
  await expect
    .poll(() =>
      list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    )
    .toBeLessThanOrEqual(1);

  // A Play all refill trims history; the playing row stays visible at the top.
  await page.locator('#player-queue-toggle').click();
  await page.locator('#mode-tracks').click();
  await submitSearch(page, '');
  await expect(page.locator('.track-result').first()).toBeVisible();
  await page.locator('#play-all').click();
  await expect(page.locator('#player-queue-count')).toHaveText('48');
  await page.locator('#player-queue-toggle').click();
  const refillList = page.locator('#player-queue-list');
  await refillList
    .locator('.player-queue-item')
    .last()
    .locator('.player-queue-track')
    .click();
  const current = refillList.locator(
    '.player-queue-item[aria-current="true"]',
  );
  await expect(current.locator('.player-queue-index')).toHaveText('1');
  await expect.poll(() => refillList.evaluate((el) => el.scrollTop)).toBe(0);
});

test('cover lightbox opens from the album dialog and the player footer', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await routeCover(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);

  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  await card.locator('.album-title').click();
  const coverButton = page.locator('#album-dialog .dialog-cover-button');
  const lightbox = page.locator('#cover-lightbox');
  const image = page.locator('#cover-lightbox-image');

  await coverButton.click();
  await expect(lightbox).toBeVisible();
  await expect(image).toHaveAttribute(
    'src',
    /\/api\/albums\/.+\/cover\/original$/,
  );
  await expect(page.locator('#cover-lightbox-title')).toHaveText('Abbey Road');

  await page.locator('#cover-lightbox-close').click();
  await expect(lightbox).toBeHidden();
  await expect(page.locator('#album-dialog')).toBeVisible();

  await coverButton.click();
  await expect(lightbox).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeHidden();

  // The player footer cover opens the same lightbox.
  await page.locator('#album-dialog .dialog-close').click();
  await card.locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await page.locator('#player-cover').click();
  await expect(lightbox).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeHidden();
  await expect(page.locator('#player')).toBeVisible();
});

test('cover lightbox falls back when the original cover is missing', async ({
  page,
}) => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480">' +
    '<rect width="480" height="480" fill="#6f6b63"/></svg>';
  await page.route(
    /\/api\/albums\/[^/]+\/cover\/original$/,
    (route) => route.fulfill({ status: 404, body: '' }),
  );
  await page.route(
    /\/api\/albums\/[^/]+\/cover$/,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: svg,
      }),
  );

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await page.locator('#album-dialog .dialog-cover-button').click();

  const image = page.locator('#cover-lightbox-image');
  await expect(image).toHaveAttribute('src', /\/api\/albums\/.+\/cover$/);
  await expect(image).toBeVisible();
});

test('a lost session keeps playback running and signs back in', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);

  // Invalidate the server session without touching the page state.
  const logout = await page.request.post('/api/session/logout');
  expect(logout.ok()).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('#login-dialog')).toBeHidden();
  await expectPlaying(page);

  // Signing in again must not restart the stream that is already playing.
  await page.locator('#session-button').click();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#session-button')).toHaveText('alice');
  await expectPlaying(page);
});

test('a stream 401 opens sign-in instead of showing a format error', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();

  // Keep the status watchdog from cleaning up first: this test is about the
  // opaque media 401 path.
  const status = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  await page.route('**/api/status', (route) =>
    route.fulfill({
      json: { ...status, authenticated: true, account: 'alice' },
    }),
  );

  const logout = await page.request.post('/api/session/logout');
  expect(logout.ok()).toBeTruthy();

  await card.locator('.album-play').click();
  await expect(page.locator('#login-dialog')).toBeVisible();
  await expect(page.locator('#session-button')).toHaveText('Sign in');
  await expect(page.locator('#player-error')).toBeHidden();

  await routeAudio(page);
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#login-dialog')).toBeHidden();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
});

test('server loss stops playback on the current track and reports in the header', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await page.locator('#player-queue-toggle').click();
  await expect(page.locator('#player-queue-panel')).toBeVisible();

  // The server disappears. Select a track that was not preloaded so its
  // stream request must fail.
  await page.route('**/api/**', (route) =>
    route.abort('connectionrefused'),
  );
  await page
    .locator('#player-queue-list .player-queue-item')
    .filter({
      has: page.locator('.player-queue-title', {
        hasText: /^While My Guitar Gently Weeps$/,
      }),
    })
    .first()
    .locator('.player-queue-track')
    .click();
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );

  const banner = page.locator('#error-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/server|connection|network/i);

  // Do not skip through the remaining queue.
  await page.waitForTimeout(2200);
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect(page.locator('#player-error')).toBeHidden();

  // Once the server returns, Play retries the failed track and clears the
  // header error.
  await page.unroute('**/api/**');
  await page.locator('#player-toggle').click();
  await expectPlaying(page);
  await expect(banner).toBeHidden();
});

test('format errors appear in the header with the Audio Station link', async ({
  page,
}) => {
  await signIn(page);
  const status = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  await page.route('**/api/status', (route) =>
    route.fulfill({
      json: { ...status, audioStationLinkEnabled: true },
    }),
  );
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await page.locator('#player-queue-toggle').click();
  await expect(page.locator('#player-queue-panel')).toBeVisible();

  // Make the next selected stream undecodable while the server stays up.
  await page.route('**/api/stream/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/plain',
      body: 'not an audio stream',
    }),
  );
  await page
    .locator('#player-queue-list .player-queue-item')
    .filter({
      has: page.locator('.player-queue-title', {
        hasText: /^While My Guitar Gently Weeps$/,
      }),
    })
    .first()
    .locator('.player-queue-track')
    .click();
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );

  const banner = page.locator('#error-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/format|could not be played/i);
  await expect(
    banner.locator('a', { hasText: 'Open in Audio Station' }),
  ).toHaveAttribute('href', /\/play\/track\/\d+/);

  // Stop on the failed track instead of advancing.
  await page.waitForTimeout(2200);
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect(page.locator('#player-error')).toBeHidden();
});

test('player state survives a reload; a restored queue waits for sign-in', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await page.locator('#player-toggle').click();

  await page.reload();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect(page.locator('#player-queue-count')).toHaveText('5');
  await expect.poll(() => audioPlaying(page)).toBe(false);

  // An expired session hides the restored queue until the user signs in.
  const logout = await page.request.post('/api/session/logout');
  expect(logout.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#player')).toBeHidden();
  expect(
    await page.evaluate(() => localStorage.getItem('happy-trails.player')),
  ).not.toBeNull();

  await page.locator('#session-button').click();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect(page.locator('#player-queue-count')).toHaveText('5');
});

test('playback resume intent survives a reload while playing', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);

  await page.reload();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
  await expect(page.locator('#player-queue-count')).toHaveText('5');
});

test('playback resume intent survives a reload across session loss', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);

  const logout = await page.request.post('/api/session/logout');
  expect(logout.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('.album-card').first()).toBeVisible();
  await expect(page.locator('#player')).toBeHidden();

  await page.locator('#session-button').click();
  await page.locator('#login-username').fill('alice');
  await page.locator('#login-password').fill('secret');
  await page.locator('#login-submit').click();
  await expect(page.locator('#player')).toBeVisible();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
  await expect(page.locator('#player-queue-count')).toHaveText('5');
});

test('Audio Station links are hidden by default and enabled by the flag', async ({
  page,
}) => {
  await signIn(page);
  const status = (await (
    await page.request.get('/api/status')
  ).json()) as Record<string, unknown>;
  expect(status.audioStationLinkEnabled).toBe(false);

  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = albumCard(page, 'Abbey Road').first();
  await expect(card).toBeVisible();
  const play = card.locator('.album-play');
  await expect(play).toContainText('Play');
  await expect(play).toHaveAttribute('title', 'Play Abbey Road');
  await expect(page.locator('#player')).toBeHidden();
  await card.locator('.album-title').click();
  await expect(page.locator('#album-dialog .dialog-play')).toContainText(
    'Play',
  );
  await expect(page.locator('#album-dialog .dialog-fallback')).toHaveCount(0);

  await page.unroute('**/api/status');
  await page.route('**/api/status', (route) =>
    route.fulfill({
      json: { ...status, audioStationLinkEnabled: true },
    }),
  );
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await expect(card).toBeVisible();
  await expect(card.locator('.album-play')).toHaveAttribute(
    'title',
    /Ctrl\/Cmd-click for Audio Station/,
  );
  await card.locator('.album-title').click();
  await expect(page.locator('#album-dialog .dialog-fallback')).toBeVisible();
});

test('the player holds a screen wake lock while playing', async ({ page }) => {
  await installWakeLockMock(page);
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expectPlaying(page);

  await expect.poll(async () => (await wakeLockCalls(page)).requests).toBe(1);
  expect((await wakeLockCalls(page)).lastType).toBe('screen');

  await page.locator('#player-toggle').click();
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect
    .poll(async () => (await wakeLockCalls(page)).releases)
    .toBeGreaterThanOrEqual(1);
});

test('full-screen Cover Flow holds a screen wake lock while active', async ({
  page,
}) => {
  await installWakeLockMock(page);
  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await page.locator('#view-switch button[data-view="coverflow"]').click();
  await expect(page.locator('.cf-root')).toBeVisible();
  await page.locator('#coverflow-fullscreen').click();
  await expect.poll(async () => (await wakeLockCalls(page)).requests).toBe(1);
  expect((await wakeLockCalls(page)).lastType).toBe('screen');

  await page.locator('#coverflow-fullscreen').click();
  await expect
    .poll(async () => (await wakeLockCalls(page)).releases)
    .toBe(1);
});

test('the player and full-screen Cover Flow share one screen wake lock', async ({
  page,
}) => {
  await installWakeLockMock(page);
  await signIn(page);
  await routeAudio(page);
  await page.goto('/');
  await expect(page.locator('#album-grid .album-card').first()).toBeVisible();
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expectPlaying(page);
  await expect.poll(async () => (await wakeLockCalls(page)).requests).toBe(1);

  const fullscreen = () =>
    page.evaluate(() => {
      const wrap = document.querySelector('.album-coverflow-wrap');
      return (
        document.fullscreenElement === wrap ||
        wrap?.classList.contains('is-expanded') === true
      );
    });
  const setCoverflowFullscreen = async (active: boolean): Promise<void> => {
    await page.locator('#coverflow-fullscreen').click();
    await expect.poll(fullscreen).toBe(active);
    // Let any queued fullscreenchange transition settle before checking holds.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
  };

  await page.locator('#view-switch button[data-view="coverflow"]').click();
  await expect(page.locator('.cf-root')).toBeVisible();
  await setCoverflowFullscreen(true);
  expect(await wakeLockCalls(page)).toMatchObject({
    requests: 1,
    releases: 0,
  });

  // Leaving full screen keeps the lock while the player is still playing.
  await setCoverflowFullscreen(false);
  expect((await wakeLockCalls(page)).releases).toBe(0);

  // Re-entering reuses the still-active sentinel without a second request.
  await setCoverflowFullscreen(true);
  expect((await wakeLockCalls(page)).requests).toBe(1);

  // Pausing the player keeps the lock while full-screen Cover Flow is active.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#player-toggle')?.click();
  });
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  expect((await wakeLockCalls(page)).releases).toBe(0);

  // Releasing the final hold releases the shared sentinel.
  await setCoverflowFullscreen(false);
  await expect
    .poll(async () => (await wakeLockCalls(page)).releases)
    .toBe(1);
});

test('Media Session position state follows playback', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);

  const available = await page.evaluate(() => {
    const session = navigator.mediaSession;
    if (!session || typeof session.setPositionState !== 'function') return false;
    const original = session.setPositionState.bind(session);
    const target = window as unknown as {
      __positionStates: Array<{
        duration: number;
        playbackRate: number;
        position: number;
      } | null>;
    };
    target.__positionStates = [];
    session.setPositionState = (state?: MediaPositionState) => {
      target.__positionStates.push(
        state
          ? {
              duration: state.duration ?? 0,
              playbackRate: state.playbackRate ?? 1,
              position: state.position ?? 0,
            }
          : null,
      );
      return original(state);
    };
    return true;
  });
  test.skip(!available, 'Media Session position state is unavailable');

  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expectPlaying(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __positionStates: Array<unknown>;
            }
          ).__positionStates.length,
      ),
    )
    .toBeGreaterThan(0);

  const state = await page.evaluate(() => {
    const states = (
      window as unknown as {
        __positionStates: Array<{
          duration: number;
          playbackRate: number;
          position: number;
        } | null>;
      }
    ).__positionStates;
    return states.at(-1) ?? null;
  });
  expect(state).not.toBeNull();
  expect(state?.duration).toBeGreaterThan(0);
  expect(state?.position).toBeGreaterThanOrEqual(0);
  expect(state?.position).toBeLessThanOrEqual(state?.duration ?? 0);
});

test('unsupported tracks show a warning icon', async ({ page }) => {
  await signIn(page);
  await routeAudio(page);
  await openAbbeyRoad(page);

  const maxwell = page
    .locator('#album-dialog .track-row')
    .filter({
      has: page.locator('.track-title', {
        hasText: /^Maxwell's Silver Hammer$/,
      }),
    })
    .first();
  await expect(maxwell.locator('.track-warning')).toHaveAttribute(
    'title',
    'Unsupported format',
  );

  const something = page
    .locator('#album-dialog .track-row')
    .filter({ has: page.locator('.track-title', { hasText: /^Something$/ }) })
    .first();
  await expect(something.locator('.track-warning')).toHaveCount(0);

  await page.goto(
    `/?view=tracks&q=${encodeURIComponent('track:"maxwell\'s silver hammer"')}`,
  );
  await expect(
    page.locator('.track-result').first().locator('.track-warning'),
  ).toHaveAttribute('title', 'Unsupported format');
});

test('playback continues while the user opens album dialogs', async ({
  page,
}) => {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  await albumCard(page, 'Abbey Road').first().locator('.album-play').click();
  await expectPlaying(page);

  await albumCard(page, 'Abbey Road').first().locator('.album-title').click();
  await expect(page.locator('#album-dialog')).toBeVisible();
  await expectPlaying(page);
  await expect(page.locator('#player-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
});
