import { test, expect, type Page } from '@playwright/test';

const WAV_SECONDS = 120;
const WAV_RATE = 8_000;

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

async function routeAudio(page: Page): Promise<void> {
  const body = wavBuffer();
  await page.route('**/api/stream/**', (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'content-type': 'audio/wav',
        'accept-ranges': 'bytes',
        'content-length': String(body.length),
      },
      body,
    }),
  );
}

async function signIn(page: Page): Promise<void> {
  const response = await page.request.post('/api/session/login', {
    data: { username: 'alice', password: 'secret' },
  });
  expect(response.ok()).toBeTruthy();
}

function abbeyRoadCard(page: Page) {
  return page
    .locator('.album-card')
    .filter({
      has: page.locator('.album-title', { hasText: /^Abbey Road$/ }),
    })
    .first();
}

async function expectPlaying(page: Page, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      async () => {
        const playing = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLAudioElement>('#player-audio audio')].some(
            (audio) => !audio.paused && audio.currentTime > 0,
          ),
        );
        if (playing) return true;
        const mobileToggle = page.locator('#player-mobile-footer-toggle');
        const toggle = (await mobileToggle.isVisible().catch(() => false))
          ? mobileToggle
          : page.locator('#player-toggle');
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

async function startAbbeyRoad(page: Page): Promise<void> {
  await signIn(page);
  await routeAudio(page);
  await page.goto(`/?q=${encodeURIComponent('album:"abbey road"')}`);
  const card = abbeyRoadCard(page);
  await expect(card).toBeVisible();
  await card.locator('.album-play').click();
  await expect(page.locator('#player-title')).toHaveText('Come Together');
  await expectPlaying(page);
}

test('mobile footer shows compact controls and opens Now Playing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startAbbeyRoad(page);

  await expect(page.locator('.player-inner')).toBeHidden();
  const footer = page.locator('#player-mobile-footer');
  await expect(footer).toBeVisible();
  await expect(page.locator('#player-mobile-title')).toHaveText('Come Together');
  await expect(page.locator('#player-mobile-artist')).toHaveText('The Beatles');
  await expect(page.locator('#player-mobile-footer-toggle')).toBeVisible();
  await expect(page.locator('#player-mobile-footer-next')).toBeVisible();
  await expect(page.locator('.player-mobile-progress')).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('#player-mobile-progress-fill')
        .evaluate((element) => Number.parseFloat(element.style.width)),
    )
    .toBeGreaterThan(0);

  await expect(page.locator('#player-mobile-footer-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
  await page.locator('#player-mobile-footer-toggle').click();
  await expect(page.locator('#player-mobile-footer-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await expect(page.locator('#player-mobile-dialog')).toBeHidden();

  await page.locator('#player-mobile-footer-toggle').click();
  await expect(page.locator('#player-mobile-footer-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );

  // Next advances without opening the full-screen view.
  await page.locator('#player-mobile-footer-next').click();
  await expect(page.locator('#player-title')).toHaveText('Something');
  await expect(page.locator('#player-mobile-dialog')).toBeHidden();

  // Tapping the progress strip (not a control) opens the full-screen sheet.
  await page.locator('.player-mobile-progress').click({ position: { x: 150, y: 1 } });
  await expect(page.locator('#player-mobile-dialog')).toBeVisible();
  await expect(page.locator('#player-mobile-now-title')).toHaveText('Something');
});

test('mobile Now Playing mirrors desktop details and controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startAbbeyRoad(page);
  await page.locator('#player-mobile-open').click();

  const dialog = page.locator('#player-mobile-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#player-mobile-cover')).toBeVisible();
  await expect(page.locator('#player-mobile-now-title')).toHaveText(
    'Come Together',
  );
  await expect(
    page.locator('#player-mobile-now-artists .player-link'),
  ).toHaveText(['The Beatles']);
  await expect(
    page.locator('#player-mobile-now-album .player-link'),
  ).toHaveText(['Abbey Road']);
  // Artist and album links use the shared player-link style: muted text
  // until hovered, not permanently accented/underlined.
  await expect(
    page.locator('#player-mobile-now-artists .player-link'),
  ).toHaveCSS('text-decoration-line', 'none');
  await expect(page.locator('#player-mobile-queue-count')).toHaveText('5');
  await expect(page.locator('#player-mobile-restart')).toBeVisible();
  await expect(page.locator('#player-mobile-previous')).toBeVisible();
  await expect(page.locator('#player-mobile-toggle')).toBeVisible();
  await expect(page.locator('#player-mobile-next')).toBeVisible();
  await expect(page.locator('#player-mobile-seek')).toBeVisible();
  await expect(page.locator('#player-mobile-volume')).toBeVisible();
  await expect(page.locator('#player-mobile-mute')).toBeVisible();

  // Transport control in the sheet works and stays in sync.
  await expect(page.locator('#player-mobile-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );
  await page.locator('#player-mobile-toggle').click();
  await expect(page.locator('#player-mobile-toggle')).toHaveAttribute(
    'aria-label',
    'Play',
  );
  await page.locator('#player-mobile-toggle').click();
  await expect(page.locator('#player-mobile-toggle')).toHaveAttribute(
    'aria-label',
    'Pause',
  );

  // Volume and mute controls work in the sheet.
  await page.locator('#player-mobile-volume').evaluate((input: HTMLInputElement) => {
    input.value = '0.4';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#player-mobile-volume')).toHaveAttribute(
    'aria-valuetext',
    '40%',
  );
  await page.locator('#player-mobile-mute').click();
  await expect(page.locator('#player-mobile-mute')).toHaveAttribute(
    'aria-label',
    'Unmute',
  );
  await page.locator('#player-mobile-mute').click();
  await expect(page.locator('#player-mobile-mute')).toHaveAttribute(
    'aria-label',
    'Mute',
  );

  // Seek preview and commit from the sheet slider.
  await page.locator('#player-mobile-seek').evaluate((input: HTMLInputElement) => {
    input.value = '42';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#player-mobile-elapsed')).toHaveText('0:42');
  await page.locator('#player-mobile-seek').evaluate((input: HTMLInputElement) => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const audio = document.querySelector<HTMLAudioElement>(
          '#player-audio audio[data-player-current="true"]',
        );
        return audio?.currentTime ?? 0;
      }),
    )
    .toBeGreaterThan(40);

  // Album link closes the mobile sheet before opening the album dialog.
  await page.locator('#player-mobile-now-album .player-link').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#album-dialog .dialog-title')).toHaveText(
    'Abbey Road',
  );
  await page.locator('#album-dialog .dialog-close').click();

  // Sheet can be reopened and dismissed with Escape.
  await page.locator('#player-mobile-open').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#player-mobile-footer')).toBeVisible();
});

test('mobile queue reuses the desktop queue with sub-header and row selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await startAbbeyRoad(page);
  await page.locator('#player-mobile-open').click();
  await page.locator('#player-mobile-queue-toggle').click();

  const dialog = page.locator('#player-mobile-dialog');
  await expect(dialog).toBeVisible();
  const panel = page.locator('#player-queue-panel');
  await expect(panel).toBeVisible();
  await expect(
    page.locator('#player-mobile-queue-slot #player-queue-panel'),
  ).toBeVisible();
  await expect(page.locator('#player-mobile-now-playing')).toBeHidden();
  await expect(page.locator('#player-queue-count-label')).toHaveText('5 tracks');
  await expect(page.locator('#player-clear')).toBeVisible();
  await expect(page.locator('#player-queue-back')).toBeVisible();
  await expect(page.locator('#player-queue-close')).toBeVisible();
  await expect(
    page.locator('#player-queue-list .player-queue-artist').first(),
  ).toHaveText('The Beatles');
  await expect(page.locator('#player-queue-list .player-link')).toHaveCount(0);

  // Durations align on the same right edge across rows.
  const durationRights = await page
    .locator('#player-queue-list .player-queue-duration')
    .evaluateAll((elements) =>
      elements.map((element) => Math.round(element.getBoundingClientRect().right)),
    );
  expect(new Set(durationRights).size).toBe(1);

  // The whole row selects the track for playback, not just the title button.
  await page
    .locator('#player-queue-list .player-queue-item')
    .nth(2)
    .locator('.player-queue-duration')
    .click();
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(panel).toBeVisible();
  await expect(
    page
      .locator('#player-queue-list .player-queue-item')
      .nth(2)
      .locator('.player-queue-index'),
  ).toHaveText('3');
  await expect(
    page
      .locator('#player-queue-list .player-queue-item')
      .nth(2),
  ).toHaveAttribute('aria-current', 'true');

  // Back arrow returns to Now Playing inside the full-screen sheet.
  await page.locator('#player-queue-back').click();
  await expect(page.locator('#player-mobile-now-playing')).toBeVisible();
  await expect(page.locator('#player-mobile-queue-view')).toBeHidden();
  await expect(panel).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(page.locator('#player-mobile-now-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );

  // Queue close (X) closes the full-screen player.
  await page.locator('#player-mobile-queue-toggle').click();
  await expect(panel).toBeVisible();
  await page.locator('#player-queue-close').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#player-mobile-footer')).toBeVisible();
});

test('desktop queue shares the sub-header, count, and whole-row selection', async ({
  page,
}) => {
  await startAbbeyRoad(page);
  await page.locator('#player-queue-toggle').click();

  const panel = page.locator('#player-queue-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('#player-queue-count-label')).toHaveText('5 tracks');
  await expect(page.locator('#player-clear')).toBeVisible();
  await expect(page.locator('#player-queue-back')).toBeHidden();
  await expect(
    page.locator('#player-queue-list .player-queue-artist').first(),
  ).toHaveText('The Beatles');

  await page
    .locator('#player-queue-list .player-queue-item')
    .nth(2)
    .locator('.player-queue-duration')
    .click();
  await expect(page.locator('#player-title')).toHaveText(
    'While My Guitar Gently Weeps',
  );
  await expect(panel).toBeVisible();
});
