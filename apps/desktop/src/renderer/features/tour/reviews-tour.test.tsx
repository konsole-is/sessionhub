import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { reviewsTour } from './reviews-tour.tsx';
import { found, layer, part, showTour, withTourLayout } from './tour-test.tsx';

// jsdom has no canvas, so xterm.js cannot draw.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    buffer = { active: { type: 'normal' }, onBufferChange() {} };
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    registerLinkProvider() {
      return { dispose() {} };
    }
    onData() {}
    onResize() {}
    focus() {}
    hasSelection() {
      return false;
    }
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

const tour = reviewsTour('claude');
const { stops } = tour;
const show = (id: string) =>
  showTour(
    tour,
    stops.findIndex((stop) => stop.id === id),
  );
const entry = () => within(part('reviews-entry'));

withTourLayout();

describe('the reviews tour', () => {
  it('leaves the card in reach of a screen reader while the review launcher is open', async () => {
    show('pick');
    await waitFor(() => expect(part('review-launcher')).toBeDefined());
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });

  it('answers a question about a line, and turns the answer into a comment', async () => {
    const user = userEvent.setup();
    const { refused } = show('changes');
    fireEvent.click(await screen.findByRole('button', { name: 'Select line 18' }), { detail: 0 });
    const file = within(part('review-file'));
    await user.type(
      await file.findByRole('textbox', { name: /line 18/ }),
      'What if the card holds more?',
    );
    await user.click(file.getByRole('button', { name: 'Ask' }));
    expect(
      await screen.findByText(/^This answer is part of the demo/, {}, { timeout: 3_000 }),
    ).toBeInTheDocument();
    await user.click(file.getByRole('button', { name: 'Turn into a comment' }));
    await user.click(await file.findByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(part('review-submit')).toHaveTextContent('the overall comment and 1 line comment'),
    );
    expect(refused).toEqual([]);
  });

  it('keeps a follow-up question in the discussion of its suggestion', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await found();
    await user.click((await entry().findAllByRole('button', { name: 'Discuss' }))[0]!);
    const discussion = within(entry().getByRole('region', { name: 'Discussion with Claude' }));
    for (const question of ['Is this a real risk?', 'And with two cards?']) {
      await user.type(discussion.getByRole('textbox'), question);
      await user.click(discussion.getByRole('button', { name: 'Send' }));
      expect(await discussion.findByText(question)).toBeInTheDocument();
    }
    await waitFor(
      () => expect(discussion.getAllByText(/^This answer is part of the demo/)).toHaveLength(2),
      { timeout: 3_000 },
    );
    expect(refused).toEqual([]);
  });

  it.each(['suggestions', 'answers'])(
    'has no way out of the Reviews tab at the stop %s',
    async (id) => {
      show(id);
      await found();
      await waitFor(() => expect(entry().getAllByRole('article')).not.toHaveLength(0));
      expect(entry().queryByRole('button', { name: 'Open in Changes' })).toBeNull();
    },
  );

  it('counts each decision on a suggestion', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await waitFor(() => expect(entry().getAllByRole('button', { name: 'Accept' })).toHaveLength(3));
    await user.click(entry().getAllByRole('button', { name: 'Accept' })[0]!);
    await waitFor(() => expect(entry().getAllByRole('button', { name: 'Accept' })).toHaveLength(2));
    await user.click(entry().getAllByRole('button', { name: 'Reject' }).at(-1)!);
    await waitFor(() => expect(entry().getAllByRole('button', { name: 'Accept' })).toHaveLength(1));
    expect(part('review-submit')).toHaveTextContent('1 suggestion to decide');
    expect(refused).toEqual([]);
  });

  it('shows the submitted review, and keeps the stop', async () => {
    const user = userEvent.setup();
    const { refused } = show('submit');
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name: /Request changes/ }));
    expect(await entry().findByText('Changes requested')).toBeInTheDocument();
    expect(layer().dataset.tourLayer).toBe('shown');
    expect(refused).toEqual([]);
  });

  it('submits a suggestion with the text that the user gave it', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await found();
    const suggestion = within((await entry().findAllByRole('article'))[0]!);
    await user.click(suggestion.getByRole('button', { name: 'Edit' }));
    const field = suggestion.getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'Round this down.');
    await user.click(suggestion.getByRole('button', { name: 'Save and accept' }));
    expect(await entry().findByText('Round this down.')).toBeInTheDocument();
    await user.click(within(layer()).getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name: /Request changes/ }));
    expect(await entry().findByText('Changes requested')).toBeInTheDocument();
    expect(entry().getByText('Round this down.')).toBeInTheDocument();
    expect(refused).toEqual([]);
  });

  it('shows the new answer of the author', async () => {
    show('answers');
    expect(
      await screen.findByText('Good catch. It now uses the language of the shopper.'),
    ).toBeInTheDocument();
    expect(entry().getByText('New')).toBeInTheDocument();
  });

  it('leads a user whose default agent cannot review to that setting', async () => {
    const user = userEvent.setup();
    const { onLeave } = showTour(reviewsTour('codex'), stops.length - 1);
    await user.click(screen.getByRole('button', { name: 'Open this setting' }));
    expect(onLeave).toHaveBeenCalledExactlyOnceWith({
      label: 'Open this setting',
      settings: 'agents',
    });
  });
});
