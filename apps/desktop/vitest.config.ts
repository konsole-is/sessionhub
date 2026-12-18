import react from '@vitejs/plugin-react';
import { configDefaults, defineProject } from 'vitest/config';
import { pendingFor } from '../../test/windows-pending.ts';

export default defineProject({
  plugins: [react()],
  test: {
    name: 'desktop',
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: [...configDefaults.exclude, ...pendingFor('apps/desktop')],
    setupFiles: ['./src/renderer/test/setup.ts'],
  },
});
