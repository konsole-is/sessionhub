import { defineConfig } from '@playwright/test';

// Each spec starts a test daemon and the built app (`make build`) against it. launchApp records
// the trace, because the trace option of Playwright covers browsers, not Electron.
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: '../../../test-results/app',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
});
