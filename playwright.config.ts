import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './tests/ui',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  expect: {
    timeout: 10_000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // The player tests play a real (synthetic) WAV. Mute the browser so
        // local test runs are silent; the media clock still advances.
        launchOptions: { args: ['--mute-audio'] },
      },
    },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        launchOptions: {
          firefoxUserPrefs: {
            'media.volume_scale': '0.0',
            // The player starts streams after async fetches; CI runners can
            // otherwise treat the click's activation as expired and block
            // playback, which pauses the UI state.
            'media.autoplay.default': 0,
            'media.autoplay.blocking_policy': 0,
          },
        },
      },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
  ],
  webServer: {
    command:
      'node --import tsx --import ./tests/helpers/test-env.ts tests/fixtures/ui-server.ts',
    url: `${baseURL}/api/status`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { UI_PORT: String(PORT) },
  },
});
