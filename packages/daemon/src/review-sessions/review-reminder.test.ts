import { beforeEach, describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';

describe('a reminder of open concerns', manyGitCommands, () => {
  const world = followedReview();
  const { asked, assess, comment, decide, ownReview, ownReviews, poll } = world;
  const { push, record, setFollowing, thread, view } = world;

  const remind = (on: boolean) =>
    world.env.client.request('reviews.setReminder', { sessionId: world.session.id, on });
  /** Resolves when nothing that sessionhub does on its own runs. */
  const settle = () => world.env.daemon.reviewReminder.run(world.session.id);
  const sent = () => world.env.host.submitted;
  /** Makes `by` request a review of the owner now, as the host shows it. */
  const requested = (by = world.author) => ({
    ownRequest: { requestedReviewer: { login: 'owner' } },
    reviewEvents: {
      nodes: [
        {
          __typename: 'ReviewRequestedEvent',
          createdAt: new Date(Date.now() + 1000).toISOString(),
          actor: { login: by },
          requestedReviewer: { login: 'owner' },
        },
      ],
    },
  });
  const waiting = { decision: 'waiting' as const, note: 'Nobody changed it.' };

  beforeEach(async () => {
    await poll([thread('T_1', [asked()])]);
    await remind(true);
  });

  /** The author requests a review, and the agent finds `patch` for the concern T_1. */
  const askEarly = async (patch: Parameters<typeof decide>[1] = waiting) => {
    const threads = [thread('T_1', [asked()])];
    const request = requested();
    await poll(threads, request);
    await assess({ concerns: [decide('T_1', patch)] });
    await settle();
    return { threads, request };
  };

  it('goes out once as a comment with the words of the owner, and does not notify', async () => {
    const { threads, request } = await askEarly();
    expect(sent()).toEqual([
      expect.objectContaining({
        commit: world.env.repo.head,
        event: 'comment',
        body: expect.stringContaining('- `changed.txt`, line 2: "Keep it lower case."'),
        threads: [],
        replies: [],
      }),
    ]);
    expect(world.alerts).toEqual([]);
    const { reminder, host, concerns } = await view();
    expect(reminder!.sent).toEqual(['PRR_1']);
    expect(host!.sentReviews.at(-1)).toMatchObject({ id: 'PRR_1', state: 'commented' });
    expect(concerns).toMatchObject([{ id: 'T_1', group: 'waiting' }]);
    // The host can show the ended request a little longer.
    await poll(threads, request);
    await settle();
    expect(sent()).toHaveLength(1);
  });

  it('is no review of the owner: it asks for nothing, and the list of what changed stays', async () => {
    const head = push({ 'added.txt': 'new\nmore\n' });
    const threads = [thread('T_1', [asked()])];
    await poll(threads, { headRefOid: head, ...requested() });
    await assess({ concerns: [decide('T_1', waiting)] });
    await settle();
    expect(sent()).toHaveLength(1);
    const now = await poll(threads, { headRefOid: head });
    expect(now.reviewedHead).toBe(world.env.repo.head);
    expect(now.changedSinceReview).toEqual(['added.txt']);
    expect(now.unreadComments).toEqual([]);
  });

  it('goes out again only for a new request', async () => {
    const { threads } = await askEarly();
    await poll(threads);
    await settle();
    expect(sent()).toHaveLength(1);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    try {
      await askEarly();
      expect(sent()).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['the agent did not assess the request', async () => {}],
    [
      'the agent found a fix',
      async () => {
        const fix = { path: 'changed.txt', line: 2 };
        await assess({ concerns: [decide('T_1', { ...waiting, fix })] });
      },
    ],
    [
      'the owner must decide on the concern',
      async () => {
        await assess({ concerns: [decide('T_1', { decision: 'ask_owner', note: 'Not sure.' })] });
      },
    ],
    [
      'the owner turned it off',
      async () => {
        await remind(false);
        await assess({ concerns: [decide('T_1', waiting)] });
      },
    ],
    [
      'the concern is settled',
      async () => {
        await assess({ concerns: [decide('T_1')] });
      },
    ],
  ])('does not go out when %s', async (_, act) => {
    await poll([thread('T_1', [asked()])], requested());
    await act();
    await settle();
    expect(sent()).toEqual([]);
  });

  it('does not go out for a request of another person', async () => {
    await poll([thread('T_1', [asked()])], requested('kim'));
    await assess({ concerns: [decide('T_1', waiting)] });
    await settle();
    expect(sent()).toEqual([]);
  });

  it('leaves out a concern that has an answer, and tells the owner of a question only', async () => {
    const answered = thread('T_2', [asked(), comment('a', world.author, 'Is upper case fine?')]);
    await poll([thread('T_1', [asked()]), answered], requested());
    await assess({
      concerns: [
        decide('T_1', waiting),
        decide('T_2', { decision: 'ask_owner', note: 'The author asks.', author_asks: true }),
      ],
      outcome: 'review_again',
      reason: 'New code came in.',
    });
    await settle();
    expect(sent()).toHaveLength(1);
    expect(String(sent()[0]!.body).match(/^- /gm)).toHaveLength(1);
    expect(world.alerts).toHaveLength(1);
    expect(world.alerts[0]!.body).toContain('The author asks.');
    const { concerns, advice } = await view();
    expect(concerns!.find(({ id }) => id === 'T_2')).toMatchObject({ group: 'needs_you' });
    expect(advice).toBeNull();
  });

  it('names a point of an overall comment by the words of the owner', async () => {
    const url = 'https://github.com/acme/widgets/pull/1#issuecomment-1';
    const own = { ...comment('C_1', 'owner', 'Good work. Can we split the file?'), url };
    const talk = { comments: { totalCount: 1, nodes: [own] } };
    await poll([], { ...talk, ...requested() });
    const point = {
      text: 'Split the file.',
      quote: 'Can we split the file?',
      decision: 'waiting' as const,
      note: 'It is one file.',
      answers: [],
      commits: [],
      author_asks: false,
    };
    await assess({ comments: [{ id: 'C_1', points: [point] }] });
    await settle();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.body).toContain(`- "Can we split the file?" ([link](${url}))`);
    // The words of the reminder are no new comment of the owner for the agent.
    const { unreadComments, points } = await poll([], talk);
    expect(unreadComments).toEqual([]);
    expect(points).toHaveLength(1);
  });

  it('names a concern again after the owner replied to the answer', async () => {
    const talk = [asked(), comment('a', world.author, 'It is fine.'), comment('b', 'owner', 'No.')];
    await poll([thread('T_1', talk)], requested());
    await assess({ concerns: [decide('T_1', waiting)] });
    await settle();
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.body).toContain('"Keep it lower case."');
  });

  it('goes out when the author requests a review before the agent heard of the first one', async () => {
    setFollowing({ heard: null, owedSince: null, askedAt: null });
    await askEarly();
    expect(sent()).toHaveLength(1);
  });

  it('does not go out for a request from before the last review of the owner', async () => {
    const early = requested();
    const last = ownReview(
      'R_2',
      'CHANGES_REQUESTED',
      record().head,
      new Date(Date.now() + 9000).toISOString(),
    );
    await poll([thread('T_1', [asked()])], {
      ...early,
      reviews: { nodes: [...ownReviews(), last] },
    });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    try {
      await assess({ concerns: [decide('T_1', waiting)] });
      await settle();
      expect(sent()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is found by the next read when the answer of the host got lost, and never sent twice', async () => {
    const { host } = world.env;
    const submit = host.submitReview.bind(host);
    vi.spyOn(host, 'submitReview').mockImplementationOnce(async (review) => {
      await submit(review);
      throw new Error(MAY_HAVE_PUBLISHED_TEXT);
    });
    const { threads } = await askEarly();
    expect((await view()).reminder!.sent).toEqual([]);
    const body = String(sent()[0]!.body);
    const listed = ownReviews().map((each) => (each.id === 'PRR_1' ? { ...each, body } : each));
    const now = await poll(threads, { ...requested(), reviews: { nodes: listed } });
    expect(now.reminder!.sent).toEqual(['PRR_1']);
    await settle();
    expect(sent()).toHaveLength(1);
  });

  it('tries three times when the host refuses it, and then tells the owner', async () => {
    const submit = vi
      .spyOn(world.env.host, 'submitReview')
      .mockRejectedValue(new Error('no permission'));
    await poll([thread('T_1', [asked()])], requested());
    await assess({
      concerns: [decide('T_1', waiting)],
      outcome: 'review_again',
      reason: 'New code came in.',
    });
    for (let index = 0; index < 5; index += 1) await settle();
    expect(submit).toHaveBeenCalledTimes(3);
    expect((await view()).advice).toMatchObject({ outcome: 'review_again' });
  });

  it('follows the choice of Submit, and is off for a review from the browser', async () => {
    world.env.daemon.store.updateReview(world.session.id, {
      following: { ...record().following, remind: null },
    });
    expect((await view()).reminder).toMatchObject({ on: false, onSubmit: true });
    for (const remindEarly of [false, true]) {
      await world.env.client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'comment',
        body: 'A text.',
        head: record().head,
        remindEarly,
      });
      expect((await view()).reminder).toMatchObject({ on: remindEarly, onSubmit: remindEarly });
      const config = await world.env.client.request('config.get', {});
      expect(config.reviews.follow.remind).toBe(remindEarly);
    }
  });

  it('uses the text of the owner', async () => {
    const config = await world.env.client.request('config.get', {});
    const follow = { ...config.reviews.follow, reminder: 'Still open:\n{concerns}' };
    await world.env.client.request('config.set', {
      config: { ...config, reviews: { ...config.reviews, follow } },
    });
    await askEarly();
    expect(sent()[0]!.body).toMatch(/^Still open:\n- `changed\.txt`, line 2: /);
  });
});
