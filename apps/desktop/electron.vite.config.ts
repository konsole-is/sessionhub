import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Only the packages in "dependencies" stay outside the bundles: node-pty and sherpa-onnx-node,
// whose native bindings cannot be bundled. Everything else, the workspace packages included,
// is bundled.
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          // The CLI and the daemon, for the packaged app.
          cli: resolve(import.meta.dirname, 'src/cli/index.ts'),
          // The speech process, which the main process starts with utilityProcess.fork.
          speech: resolve(import.meta.dirname, 'src/speech/worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // A sandboxed preload script must be CommonJS.
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/preload/index.ts'),
          confirm: resolve(import.meta.dirname, 'src/preload/confirm.ts'),
          theme: resolve(import.meta.dirname, 'src/preload/theme.ts'),
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    plugins: [react()],
  },
});
