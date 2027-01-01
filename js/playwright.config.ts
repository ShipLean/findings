import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: 'list',
  // Behind the guard's own proxy (tests/support/fixtures.ts), which Firefox drops as a context closes.
  use: { launchOptions: { proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost,127.0.0.1' } } },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
});
