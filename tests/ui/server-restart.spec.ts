import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { expect, test, type Page } from '@playwright/test';

/** Port 0 asks the OS for a free local port. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('No TCP port')));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function startFixtureServer(
  port: number,
): Promise<{ child: ChildProcess; baseUrl: string }> {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      './tests/helpers/test-env.ts',
      'tests/fixtures/ui-server.ts',
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        UI_PORT: String(port),
        // Stream slowly so an outage cuts the active track before it finishes.
        UI_SLOW_AUDIO_SECONDS: '120',
        UI_SLOW_AUDIO_INITIAL_BYTES: '262144',
        UI_SLOW_AUDIO_CHUNK_BYTES: '1024',
        UI_SLOW_AUDIO_DELAY_MS: '100',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Fixture server exited early:\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/status`);
      if (response.ok) return { child, baseUrl };
    } catch {
      // Keep waiting for the server to listen.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  child.kill('SIGKILL');
  throw new Error(`Fixture server did not start:\n${output}`);
}

async function stopFixtureServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  await exited;
}

async function activeAudio(page: Page): Promise<{
  currentTime: number;
  paused: boolean;
  src: string | null;
}> {
  return page.evaluate(() => {
    const audio = document.querySelector<HTMLAudioElement>(
      '#player-audio audio[data-player-current="true"]',
    );
    return {
      currentTime: audio?.currentTime ?? 0,
      paused: audio?.paused ?? true,
      src: audio?.getAttribute('src') ?? null,
    };
  });
}

async function expectPlaying(page: Page, timeout = 30_000): Promise<void> {
  await expect
    .poll(
      async () => {
        if (await audioPlaying(page)) return true;
        const toggle = page.locator('#player-toggle');
        if (
          (await toggle.isVisible().catch(() => false)) &&
          (await toggle.isEnabled().catch(() => false)) &&
          (await toggle.getAttribute('aria-label')) === 'Play'
        ) {
          await toggle.click({ timeout: 1_000 }).catch(() => {});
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

test('server outage and reconnection keeps the active queue resumable', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName === 'webkit',
    'WebKit does not reliably start the synthetic slow stream in CI',
  );
  test.setTimeout(120_000);
  const port = await freePort();
  let server = await startFixtureServer(port);
  let failStreams = false;
  try {
    const baseUrl = server.baseUrl;
    const login = await page.request.post(`${baseUrl}/api/session/login`, {
      data: { username: 'alice', password: 'secret' },
    });
    expect(login.ok()).toBeTruthy();

    // Let the initial stream through to the real server, but return 503 for
    // retries once the outage starts (like a reverse proxy in front of a down
    // backend).
    await page.route('**/api/stream/**', (route) =>
      failStreams
        ? route.fulfill({ status: 503, body: '' })
        : route.continue(),
    );

    await page.goto(
      `${baseUrl}/?q=${encodeURIComponent('album:"abbey road"')}`,
    );
    const card = page
      .locator('.album-card')
      .filter({
        has: page.locator('.album-title', { hasText: /^Abbey Road$/ }),
      })
      .first();
    await expect(card).toBeVisible();
    await card.locator('.album-play').click();
    await expect(page.locator('#player-title')).toHaveText('Come Together');
    await expectPlaying(page, 60_000);
    const startedAt = (await activeAudio(page)).currentTime;
    expect(startedAt).toBeGreaterThan(0);

    // Drain the buffered part of the slow stream quickly so the outage cuts
    // the current track substantially before its end.
    await page.evaluate(() => {
      for (const audio of document.querySelectorAll<HTMLAudioElement>(
        '#player-audio audio',
      )) {
        audio.playbackRate = 4;
      }
    });

    // Server goes away. Chromium/Firefox surface a connection error after the
    // buffered part drains; WebKit instead stalls the element silently.
    failStreams = true;
    await stopFixtureServer(server.child);
    let previousPosition = -1;
    let interrupted = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const bannerVisible = await page
        .locator('#error-banner')
        .isVisible()
        .catch(() => false);
      const audio = await activeAudio(page);
      if (
        bannerVisible ||
        audio.paused ||
        (previousPosition >= 0 && audio.currentTime <= previousPosition)
      ) {
        interrupted = true;
        break;
      }
      previousPosition = audio.currentTime;
      await page.waitForTimeout(300);
    }
    expect(interrupted).toBe(true);
    const interruptedAt = (await activeAudio(page)).currentTime;
    expect(interruptedAt).toBeGreaterThan(0);
    // The 120-second stream was cut well short of its end.
    expect(interruptedAt).toBeLessThan(60);

    // The client sees the failed status probe while the server is away.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(250);

    // Server returns; the in-memory session was lost in the restart. The next
    // status poll detects the reconnection and the unauthenticated session.
    server = await startFixtureServer(port);
    failStreams = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('#session-button')).toHaveText('Sign in');

    // The queue itself is still present in the player state.
    await expect(page.locator('#player-queue-count')).toHaveText('5');

    // Sign back in and expect the queue to resume the interrupted track near
    // the saved position instead of staying aborted.
    await page.locator('#session-button').click();
    await page.locator('#login-username').fill('alice');
    await page.locator('#login-password').fill('secret');
    await page.locator('#login-submit').click();
    await expect(page.locator('#session-button')).toHaveText('alice');
    await expect(page.locator('#player')).toBeVisible();
    await expect(page.locator('#player-title')).toHaveText('Come Together');
    await expectPlaying(page, 20_000);
    const resumed = await activeAudio(page);
    expect(resumed.currentTime).toBeGreaterThan(
      Math.max(0, interruptedAt - 5),
    );
  } finally {
    await stopFixtureServer(server.child);
  }
});
