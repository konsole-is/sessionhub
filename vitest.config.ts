import { defineConfig } from 'vitest/config';
import { timeouts } from './test/timeouts.ts';

const packageProjects = ['protocol', 'daemon', 'cli'].map((name) => ({
  test: {
    name: `@sessionhub/${name}`,
    root: `./packages/${name}`,
    ...timeouts,
  },
}));

export default defineConfig({
  test: {
    projects: [...packageProjects, 'apps/desktop', 'apps/mobile'],
    globalSetup: ['./test/temp-folder.ts'],
    coverage: {
      provider: 'v8',
      // lcov.info is the report that sessionhub reads (report_coverage, link_tests).
      reporter: ['text-summary', 'lcov'],
      reportsDirectory: 'coverage',
      include: [
        'packages/*/src/**',
        'packages/*/bin/**',
        'apps/desktop/src/**',
        'apps/mobile/src/**',
      ],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts'],
    },
  },
});
