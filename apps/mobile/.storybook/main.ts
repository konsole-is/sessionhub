import type { StorybookConfig } from '@storybook/react-native-web-vite';
import { mergeConfig, type Plugin } from 'vite';
import excerpts from './review-excerpts.json' with { type: 'json' };

const patches = new Map(
  Object.entries(excerpts).map(
    ([path, value]) => ['review/' + path + '.json', JSON.stringify(value)] as const,
  ),
);
const reviewPlugin: Plugin = {
  name: 'sessionhub-sample-diffs',
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const body = patches.get(request.url?.slice(1) ?? '');
      if (!body) return next();
      response.setHeader('Content-Type', 'application/json');
      response.end(body);
    });
  },
  generateBundle() {
    for (const [fileName, source] of patches) this.emitFile({ type: 'asset', fileName, source });
  },
};

const config: StorybookConfig = {
  framework: '@storybook/react-native-web-vite',
  stories: ['../src/**/*.stories.tsx'],
  core: { disableTelemetry: true },
  viteFinal(config) {
    return mergeConfig(config, {
      plugins: [reviewPlugin],
      resolve: { alias: { 'lucide-react-native': 'lucide-react' } },
    });
  },
};

export default config;
