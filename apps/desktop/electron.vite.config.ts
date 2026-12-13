import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// The workspace packages ship TypeScript sources, so they are bundled
// instead of loaded by Electron at run time.
const bundled = ['@sessionhub/protocol'];

export default defineConfig({
  main: {
    build: { externalizeDeps: { exclude: bundled } },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: bundled },
      // A sandboxed preload script must be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
