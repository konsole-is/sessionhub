import { defineConfig } from 'vitest/config';

// The end-to-end flows: each test starts a real daemon process, so they run apart from the
// unit tests (`pnpm test:e2e`).
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.test.ts'],
    globalSetup: ['./test/temp-folder.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
