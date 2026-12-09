import { defineConfig } from '@playwright/test';
import base from './playwright.config.mjs';

// Exercise the same native contracts in each engine, including closed shadow
// roots, native top-layer behavior, focus and explicit resource disposal.
export default defineConfig({
  ...base,
  timeout: 30000,
  use: { ...base.use, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
