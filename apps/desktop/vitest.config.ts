import react from '@vitejs/plugin-react';
import { defineProject } from 'vitest/config';
import { timeouts } from '../../test/timeouts.ts';

export default defineProject({
  plugins: [react()],
  test: {
    name: 'desktop',
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/renderer/test/setup.ts'],
    ...timeouts,
  },
});
