import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:4173/health',
    reuseExistingServer: true,
    timeout: 120_000,
    env: { SWITCHBACK_PORT: '4174', SWITCHBACK_DATA_DIR: '.switchback-e2e' },
  },
});
