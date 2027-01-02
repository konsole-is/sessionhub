import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
const review = () => within(part('review-changes'));
/** Opens a comment of the new review from the list, and gives its block. */
const openComment = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(await review().findByRole('button', { name }));
  const groups = await review().findAllByRole('group', { name: /comment, line/i });
  return within(groups.find((group) => group.textContent!.includes('encodeURIComponent'))!);
};

withTourLayout();
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe('the reviews tour', () => {
  it('shows the reply that needs a decision in Phases beside the terminal', async () => {
    show('sidebar');
    await screen.findByRole('tab', { name: 'Phases', selected: true });
    const terminal = within(part('session-terminal'));
    expect(terminal.getByText('Review changes')).toHaveTextContent('Waits for you');
    expect(terminal.getByText('Approve the pull request').closest('li')).toHaveAttribute(
      'data-state',
      'next',
    );
  });

  it.each([
    [/Request changes/, 'Wait for the author', 'doing'],
    [/^Comment/, 'Wait for the author', 'doing'],
    [/^Approve.*main/, 'Approve the pull request', 'done'],
  ] as const)('updates Overview after choosing %s in the demo', async (name, title, state) => {
    const user = userEvent.setup();
    const { refused } = show('briefing');
    const phases = () =>
      waitFor(() => within(part('session-overview')).getByRole('region', { name: 'Phases' }));
    await found();
    expect(await phases()).toHaveTextContent('Review the pull request · Waits for you');
    const distance =
      stops.findIndex(({ id }) => id === 'submit') - stops.findIndex(({ id }) => id === 'briefing');
    const move = async (direction: 'Next' | 'Back') => {
      for (let i = 0; i < distance; i++)
        await user.click(within(layer()).getByRole('button', { name: direction }));
    };
    await move('Next');
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name }));
    await waitFor(() =>
      expect(part('review-submit')).toHaveTextContent(/^Your review is on GitHub/),
    );
    await move('Back');
    const list = within(await phases());
    expect(list.getByText(title).closest('li')).toHaveAttribute('data-state', state);
    if (state === 'doing')
      expect(list.getByText('Review changes').closest('li')).toHaveAttribute('data-state', 'next');
    expect(refused).toEqual([]);
  });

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
    const form = within(
      (await file.findByRole('textbox', { name: 'Comment on line 18' })).closest('tr')!,
    );
    await user.click(form.getByRole('tab', { name: 'Claude · Private' }));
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
      expect(part('review-submit')).toHaveTextContent(
        'Will be sent: 2 line comments. 4 suggestions to decide.',
      ),
    );
    expect(refused).toEqual([]);
  });

  it('moves from Files to the suggestions by keyboard and keeps the focus inside the step', async () => {
    const user = userEvent.setup();
    show('changes');
    expect(await screen.findByRole('tab', { name: 'Files', selected: true })).toBeVisible();
    await user.keyboard('{ArrowRight}');
    const list = await screen.findByRole('region', { name: 'Your new review' });
    await user.tab({ shift: true });
    expect(list).toContainElement(document.activeElement as HTMLElement);
    await user.tab();
    expect(within(layer()).getByRole('button', { name: 'Leave tour' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Submit review…' }));
    expect(screen.queryByRole('menu')).toBeNull();
    await user.keyboard('{ArrowLeft}');
    expect(await screen.findByRole('tab', { name: 'Files', selected: true })).toBeVisible();
  });

  it('keeps a follow-up question in the discussion of its suggestion', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await found();
    const comment = await openComment(user, /^gift-card.*To decide.*address/);
    const discussion = within(comment.getByRole('region', { name: 'Discussion with Claude' }));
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

  it('has no way out of the Reviews tab', async () => {
    show('concerns');
    await found();
    await waitFor(() => expect(entry().getAllByRole('article')).not.toHaveLength(0));
    expect(
      entry().queryByRole('button', { name: /Open in Changes|Write a review|Continue/ }),
    ).toBeNull();
  });

  it('counts each decision on a suggestion, also on the overall comment', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await found();
    expect(
      await review().findByRole('tab', { name: /^Your review/, selected: true }),
    ).toBeVisible();
    await user.click(await review().findByRole('button', { name: /^Overall comment/ }));
    const page = within(await review().findByRole('region', { name: 'Overall comment' }));
    expect(part('review-submit')).toHaveTextContent('4 suggestions to decide');
    await user.click(page.getByRole('button', { name: 'Add to review' }));
    await waitFor(() =>
      expect(part('review-submit')).toHaveTextContent(
        'Will be sent: your overall comment and 1 line comment. 3 suggestions to decide.',
      ),
    );
    expect(
      review().getByRole('tab', { name: 'Your review 3 suggestions to decide' }),
    ).toBeVisible();
    expect(refused).toEqual([]);
  });

  it('sends a suggestion with the text that the user gave it, and keeps the stop', async () => {
    const user = userEvent.setup();
    const { refused } = show('suggestions');
    await found();
    const comment = await openComment(user, /^gift-card.*To decide.*address/);
    await user.click(comment.getByRole('button', { name: 'Edit' }));
    const field = comment.getByRole('textbox', { name: 'Comment text' });
    await user.clear(field);
    await user.type(field, 'Round this down.');
    await user.click(comment.getByRole('button', { name: 'Add to review' }));
    expect(
      await review().findByRole('button', { name: /In review.*Round this down/ }),
    ).toBeVisible();
    await user.click(within(layer()).getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name: /Request changes/ }));
    await waitFor(() =>
      expect(part('review-submit')).toHaveTextContent(/^Your review is on GitHub/),
    );
    expect(part('review-submit')).not.toHaveTextContent('to decide');
    expect(review().getByRole('region', { name: /^Your comment/ })).toHaveTextContent(
      'Round this down.',
    );
    expect(layer().dataset.tourLayer).toBe('shown');
    expect(refused).toEqual([]);
  });

  it('can send the review before any decision on a suggestion', async () => {
    const user = userEvent.setup();
    const { refused } = show('submit');
    await found();
    expect(part('review-submit')).toHaveTextContent(
      'Will be sent: 1 line comment. 4 suggestions to decide.',
    );
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name: /Request changes/ }));
    await waitFor(() =>
      expect(part('review-submit')).toHaveTextContent(/^Your review is on GitHub/),
    );
    expect(refused).toEqual([]);
  });

  it('opens the concern that needs the user, with the new answer and what the agent says', async () => {
    show('concerns');
    expect(
      await screen.findByText('Two dates do not fit on a phone. Is the last date enough?'),
    ).toBeInTheDocument();
    expect(entry().getByText('New')).toBeInTheDocument();
    expect(entry().getByText(/^Sam asks if one date is enough/)).toBeInTheDocument();
    expect(
      entry().getByRole('region', { name: 'Suggested reply to sam, not sent' }),
    ).toBeInTheDocument();
  });

  it('shows one concern in each group of the last stop', async () => {
    show('concerns');
    await found();
    const groups = await entry().findByRole('radiogroup', { name: 'Show concerns' });
    for (const name of [/^Needs you\s*1$/, /^Waiting for sam\s*1$/, /^Settled\s*1$/])
      expect(within(groups).getByRole('radio', { name })).toBeInTheDocument();
  });

  it('shows in the sidebar that the sent review waits for the author', async () => {
    const user = userEvent.setup();
    const { refused } = show('submit');
    await found();
    await user.click(await screen.findByRole('button', { name: 'Submit review…' }));
    await user.click(await screen.findByRole('menuitem', { name: /Request changes/ }));
    await waitFor(() =>
      expect(part('sidebar-reviews')).toHaveTextContent('acme/storefront · Waiting for the author'),
    );
    expect(refused).toEqual([]);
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
