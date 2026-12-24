import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Decorator, Preview } from '@storybook/react-vite';
import { builtInThemes, midnight } from '@sessionhub/protocol/themes';
import { useState, type ReactNode } from 'react';
import { ThemeStyles } from '../src/renderer/features/themes/ThemeStyles.tsx';
import {
  installStoryBridge,
  type StoryBridgeOptions,
} from '../src/renderer/stories/storyBridge.ts';
import '../src/renderer/styles/global.css';

/**
 * Installs the fake bridge of the story before the story renders, and gives the story a query
 * client of its own, so no story sees the data of another.
 */
function StoryData({ options, children }: { options: StoryBridgeOptions; children: ReactNode }) {
  const [client] = useState(() => {
    installStoryBridge(options);
    return new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const withStoryData: Decorator = (Story, context) => (
  // A new key for each story starts a new bridge and a new query client.
  <StoryData key={context.id} options={(context.parameters.bridge ?? {}) as StoryBridgeOptions}>
    <ThemeStyles
      theme={builtInThemes.find(({ id }) => id === context.parameters.theme) ?? midnight}
    />
    {/* The global styles stop the page from scrolling, so a tall story scrolls in here. */}
    <div style={{ height: '100vh', overflow: 'auto' }}>
      <Story />
    </div>
  </StoryData>
);

const preview: Preview = {
  decorators: [withStoryData],
  parameters: { layout: 'fullscreen' },
};

export default preview;
