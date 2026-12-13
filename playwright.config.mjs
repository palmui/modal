import { defineConfig } from '@playwright/test';
const mutation = process.env.PALMUI_BROWSER_MUTATION === '1';
const port = mutation ? Number(process.env.PALMUI_MUTATION_PORT) : 5174;
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('Invalid mutation server port');
const origin = 'http://127.0.0.1:' + port;
export default defineConfig({
  forbidOnly: !!process.env.CI,
  testDir: './tests/browser',
  timeout: 15000,
  use: { browserName: 'chromium', baseURL: origin, reducedMotion: 'reduce', viewport: { width: 900, height: 700 } },
  webServer: { command: mutation ? 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ' + port + ' --strictPort' : 'npm run serve', url: origin + '/tests/browser/fixture.html', reuseExistingServer: !mutation && !process.env.CI, timeout: 30000 },
});
