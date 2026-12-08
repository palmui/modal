import { defineConfig } from '@playwright/test';
export default defineConfig({
  forbidOnly: !!process.env.CI,
  testDir: './tests/browser',
  timeout: 15000,
  use: { browserName: 'chromium', baseURL: 'http://127.0.0.1:5174', reducedMotion: 'reduce', viewport: { width: 900, height: 700 } },
  webServer: { command: 'npm run serve', url: 'http://127.0.0.1:5174/tests/browser/fixture.html', reuseExistingServer: !process.env.CI, timeout: 30000 },
});
