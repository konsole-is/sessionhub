import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/desktop'],
    coverage: {
      provider: 'v8',
      // lcov.info is the report that sessionhub reads (report_coverage, link_tests).
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: ['packages/*/src/**', 'packages/*/bin/**', 'apps/desktop/src/**'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts'],
    },
  },
});
