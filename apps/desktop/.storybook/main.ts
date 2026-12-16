import type { StorybookConfig } from '@storybook/react-vite';

// Storybook shows the components of the renderer one at a time, with fixed data. Each story
// file sits next to its component. `make storybook` starts it for a worktree.
const config: StorybookConfig = {
  stories: ['../src/renderer/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  core: { disableTelemetry: true },
};

export default config;
