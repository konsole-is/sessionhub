import { defineProject } from 'vitest/config';
import { timeouts } from '../../test/timeouts.ts';

export default defineProject({
  resolve: {
    alias: { 'react-native': 'react-native-web', 'lucide-react-native': 'lucide-react' },
    extensions: ['.web.ts', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
  },
  test: {
    name: 'mobile',
    environment: 'jsdom',
    include: ['src/**/*.test.tsx'],
    ...timeouts,
  },
});
