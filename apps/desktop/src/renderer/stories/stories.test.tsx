import { composeStories, setProjectAnnotations } from '@storybook/react-vite';
import { render, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import preview from '../../../.storybook/preview.tsx';

setProjectAnnotations(preview);

type StoryModule = Parameters<typeof composeStories>[0];
const files = import.meta.glob<StoryModule>('../**/*.stories.tsx', { eager: true });

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  for (const key of ['showPopover', 'hidePopover'] as const) {
    if (!HTMLElement.prototype[key])
      Object.defineProperty(HTMLElement.prototype, key, { configurable: true, value: vi.fn() });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('stories', () => {
  beforeAll(() => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = vi.fn();
    return () => {
      Element.prototype.scrollIntoView = original;
    };
  });

  it('finds the story files', () => {
    expect(Object.keys(files).length).toBeGreaterThan(0);
  });

  describe.each(Object.entries(files))('%s', (_path, module) => {
    // A composed story renders with the decorators and parameters of its file and of the preview.
    const stories = Object.entries(composeStories(module)) as Array<[string, ComponentType]>;
    it.each(stories)('%s renders without an error', async (_name, Story) => {
      const errors = vi.spyOn(console, 'error');
      const { container } = render(<Story />);
      await waitFor(() => expect(container).not.toBeEmptyDOMElement());
      // A query of a story settles after a tick: an error it logs shows up then.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(errors).not.toHaveBeenCalled();
    });
  });
});
