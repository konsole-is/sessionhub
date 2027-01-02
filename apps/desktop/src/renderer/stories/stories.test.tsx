import { composeStories, setProjectAnnotations } from '@storybook/react-vite';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import preview from '../../../.storybook/preview.tsx';
import * as sessionStories from '../features/session/SessionNavigation.stories.tsx';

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

  describe('session navigation', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
    });

    it('removes a resolved question from the Changes count', async () => {
      const { Changes } = composeStories(sessionStories);
      render(<Changes />);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: /guest-cart\.ts/ }));
      expect(screen.getAllByText('1 open comment').length).toBeGreaterThan(0);
      await user.click(await screen.findByRole('button', { name: 'Resolve' }));
      await waitFor(() => expect(screen.queryAllByText('1 open comment')).toHaveLength(0));
    });

    it('removes a resolved concern from Your review', async () => {
      const { ReviewConcerns } = composeStories(sessionStories);
      render(<ReviewConcerns />);
      const user = userEvent.setup();
      const concerns = within(await screen.findByRole('region', { name: 'Open concerns' }));
      expect(concerns.getAllByRole('button')).toHaveLength(2);
      const reviewed = screen.getByRole('checkbox', { name: 'Reviewed' });
      await user.click(reviewed);
      await waitFor(() => expect(reviewed).toBeChecked());
      expect(screen.getByText(/acme\/storefront · 1 concern needs you/)).toBeInTheDocument();
      await user.click(screen.getAllByRole('button', { name: 'Resolve' })[0]!);
      await waitFor(() => expect(concerns.getAllByRole('button')).toHaveLength(1));
    });

    it('starts each review story with a fresh draft after a discard', async () => {
      const { ReviewDraft, ReviewChanges } = composeStories(sessionStories);
      const first = render(<ReviewDraft />);
      const user = userEvent.setup();
      const suggestion = () => screen.queryByRole('button', { name: /pay\.ts · line 6/ });
      expect(
        await screen.findByText(/acme\/storefront · 4 suggestions to decide/),
      ).toBeInTheDocument();
      await user.click(await screen.findByRole('button', { name: 'Discard review' }));
      expect(suggestion()).toBeVisible();
      await user.click(await screen.findByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(suggestion()).toBeNull());
      first.unmount();
      for (const Story of [ReviewChanges, ReviewDraft]) {
        const next = render(<Story />);
        await user.click(await screen.findByRole('tab', { name: /Your review/ }));
        await waitFor(() => expect(suggestion()).toBeVisible());
        next.unmount();
      }
    });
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
