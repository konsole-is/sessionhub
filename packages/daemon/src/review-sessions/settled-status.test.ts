import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';

describe('what a review shows once nothing is left for the owner', manyGitCommands, () => {
  const world = followedReview();
  const { asked, assess, comment, decide, ownReview, ownReviews, poll, thread, view } = world;

  const isoAfter = (last: { createdAt: string }, ms = 500) =>
    new Date(Date.parse(last.createdAt) + ms).toISOString();
  /** The reviews on GitHub after the owner approved there at the time `at`. */
  const approvedOnGitHub = (at: string) => ({
    reviews: { nodes: [...ownReviews(), ownReview('R_2', 'APPROVED', world.env.repo.head, at)] },
  });
  const merged = (at: string) => ({ state: 'MERGED', closedAt: at });
  const store = () => world.env.daemon.store;
  const shown = async () => {
    const sessions = await world.env.client.request('sessions.list', {});
    const { state, attention, review } = sessions.find(({ id }) => id === world.session.id)!;
    return { state, attention, turn: review!.turn, ended: review!.ended };
  };
  const idle = () => store().updateSession(world.session.id, { state: 'idle', attention: null });
  /** Stores a question that the agent asked the owner at the time `at`. */
  const ask = (question: string, at: number) => {
    store().updateSession(world.session.id, {
      state: 'needs_you',
      attention: question,
      attentionKind: 'question',
    });
    store().addActivity(world.session.id, question, 'attention', at);
  };
  /** A thread where the author disagrees, which the agent handed to the owner. */
  const disagreement = async () => {
    const [q, a] = [asked(), comment('a', world.author, 'I would rather not.')];
    await poll([thread('T_1', [q])]);
    await poll([thread('T_1', [q, a])]);
    await assess({
      concerns: [decide('T_1', { decision: 'ask_owner', note: 'They disagree.' })],
      outcome: 'ask_owner',
    });
    idle();
    expect(await shown()).toMatchObject({ state: 'needs_you', attention: '1 concern needs you' });
    return { q, a };
  };

  it('settles a concern that the owner approved over, until someone writes in it again', async () => {
    const { q, a } = await disagreement();
    const approval = approvedOnGitHub(isoAfter(a));
    const { concerns, newComments } = await poll([thread('T_1', [q, a])], approval);
    expect(concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
    expect(newComments).toEqual([]);
    expect(await shown()).toMatchObject({ state: 'idle', turn: 'approved' });
    const later = comment('later', world.author, 'One more thing.');
    const after = await poll([thread('T_1', [q, a, later])], approval);
    expect(after.concerns![0]!.group).not.toBe('settled');
  });

  it('opens an approved concern again when its answer on the whole pull request is edited', async () => {
    const [q, answer] = [asked(), comment('answer', world.author, 'I would rather not.')];
    const wide = (node: typeof answer) => ({ comments: { totalCount: 1, nodes: [node] } });
    const handOver = () =>
      assess({
        concerns: [decide('T_1', { decision: 'ask_owner', answers: ['answer'] })],
        outcome: 'ask_owner',
      });
    await poll([thread('T_1', [q])], wide(answer));
    await handOver();
    const approval = approvedOnGitHub(isoAfter(answer));
    const approved = await poll([thread('T_1', [q])], { ...wide(answer), ...approval });
    expect(approved.concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
    expect(approved.newComments).toEqual([]);
    const edited = { ...answer, body: 'No, sorry.', lastEditedAt: isoAfter(answer, 900) };
    const after = await poll([thread('T_1', [q])], { ...wide(edited), ...approval });
    expect(after.concerns![0]!.group).not.toBe('settled');
    expect(after.newComments).toEqual(['answer']);
    await handOver();
    expect((await view()).concerns).toMatchObject([{ group: 'needs_you' }]);
  });

  describe('a concern from a comment on the whole pull request', () => {
    const talk = (...nodes: Array<ReturnType<typeof comment>>) => ({
      comments: { totalCount: nodes.length, nodes },
    });
    /** A point of the owner's comment that the author answered, handed to the owner. */
    const answeredPoint = async () => {
      const mine = comment('mine', 'owner', 'Move the retry to the queue.');
      const answer = comment('answer', world.author, 'I would rather not.');
      await poll([], talk(mine, answer));
      const point = {
        text: 'Move the retry to the queue.',
        quote: 'Move the retry to the queue.',
        decision: 'ask_owner' as const,
        note: 'They disagree.',
        author_asks: false,
        answers: ['answer'],
        commits: [],
      };
      await assess({ comments: [{ id: 'mine', points: [point] }], outcome: 'ask_owner' });
      const { concerns, newComments } = await view();
      expect(concerns).toMatchObject([{ kind: 'point', group: 'needs_you' }]);
      expect(newComments).toEqual(['answer']);
      return { mine, answer, id: concerns![0]!.id };
    };

    it('is settled by an approval, unless the owner edits the comment after it', async () => {
      const { mine, answer } = await answeredPoint();
      const approval = approvedOnGitHub(isoAfter(answer));
      const { concerns, newComments } = await poll([], { ...talk(mine, answer), ...approval });
      expect(concerns).toMatchObject([{ kind: 'point', group: 'settled', settledBy: 'you' }]);
      expect(newComments).toEqual([]);
      const edited = { ...mine, lastEditedAt: isoAfter(answer, 900) };
      const after = await poll([], { ...talk(edited, answer), ...approval });
      expect(after.concerns![0]!.group).not.toBe('settled');
    });

    it('is open again when the owner takes an answer out of it after the approval', async () => {
      const { mine, answer, id } = await answeredPoint();
      const at = isoAfter(answer);
      await poll([], { ...talk(mine, answer), ...approvedOnGitHub(at) });
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(at) + 1);
      const change = { sessionId: world.session.id, id, action: 'unmatch', commentId: 'answer' };
      await world.env.client
        .request('reviews.editPoint', change as never)
        .finally(() => now.mockRestore());
      expect((await view()).concerns![0]!.group).not.toBe('settled');
    });

    it('is no longer new once the owner answered it in the chat', async () => {
      const { id } = await answeredPoint();
      await assess({ concerns: [decide(id)], outcome: 'wait', owner_answered: [id] });
      const { concerns, newComments } = await view();
      expect(concerns).toMatchObject([{ group: 'settled' }]);
      expect(newComments).toEqual([]);
    });
  });

  it('takes a comment of the owner on GitHub as an answer to the reviews before it', async () => {
    const mine = comment('mine', 'owner', 'Thanks, both are fine.');
    const reviewAt = (id: string, ms: number) => ({
      ...ownReview(id, 'COMMENTED', world.env.repo.head, isoAfter(mine, ms)),
      body: `${id}.`,
      viewerDidAuthor: false,
      author: { login: world.author, __typename: 'User' },
    });
    const { newComments } = await poll([], {
      comments: { totalCount: 1, nodes: [mine] },
      reviews: { nodes: [...ownReviews(), reviewAt('before', -500), reviewAt('after', 500)] },
    });
    expect(newComments).toEqual(['after']);
  });

  it('leaves a concern that the agent settled to the agent, so that its thread gets resolved', async () => {
    const [q, a] = [asked(), comment('a', world.author, 'Done.')];
    await poll([thread('T_1', [q])]);
    await poll([thread('T_1', [q, a])]);
    await assess({ concerns: [decide('T_1')], outcome: 'approve' });
    const { concerns } = await poll([thread('T_1', [q, a])], approvedOnGitHub(isoAfter(a)));
    expect(concerns).toMatchObject([{ group: 'settled', settledBy: 'agent' }]);
  });

  it('opens a concern again when the approval is dismissed', async () => {
    const { q, a } = await disagreement();
    const at = isoAfter(a);
    await poll([thread('T_1', [q, a])], approvedOnGitHub(at));
    const dismissed = ownReview('R_2', 'DISMISSED', world.env.repo.head, at);
    const { concerns } = await poll([thread('T_1', [q, a])], {
      reviews: { nodes: [...ownReviews(), dismissed] },
    });
    expect(concerns![0]!.group).not.toBe('settled');
  });

  it('keeps what the owner asks in the approving review open, and shows the approval', async () => {
    const nit = comment('nit', 'owner', 'Rename it some day.');
    const suggestion = {
      ...thread('T_2', [nit]),
      reviewOf: { nodes: [{ pullRequestReview: { id: 'R_2' } }] },
    };
    const { concerns, approval } = await poll([suggestion], approvedOnGitHub(nit.createdAt));
    idle();
    expect(concerns).toMatchObject([{ group: 'waiting' }]);
    expect(approval?.waitsOn).toBe('approved');
    expect(await shown()).toMatchObject({ state: 'idle', turn: 'approved' });
  });

  it('shows the approval in place of what the agent waits on', async () => {
    const q = asked();
    await poll([thread('T_1', [q])]);
    store().updateSession(world.session.id, {
      state: 'waiting',
      attention: 'the answer of the author',
      waitingSince: Date.now(),
    });
    expect(await shown()).toMatchObject({ state: 'waiting', turn: 'author' });
    await poll([thread('T_1', [q])], approvedOnGitHub(isoAfter(q)));
    expect(await shown()).toEqual({ state: 'idle', attention: null, turn: 'approved' });
  });

  it('is done at the merge, also with a comment that the agent did not assess', async () => {
    const { q, a } = await disagreement();
    const last = comment('last', world.author, 'Merging.');
    const comments = { totalCount: 1, nodes: [last] };
    await poll([thread('T_1', [q, a])], { comments });
    const alerts = world.alerts.length;
    const { concerns, newComments } = await poll([thread('T_1', [q, a])], {
      comments,
      ...merged(isoAfter(last)),
    });
    expect(await shown()).toEqual({ state: 'idle', attention: null, ended: 'merged' });
    expect(newComments).toEqual([]);
    expect(concerns).toMatchObject([{ group: 'waiting' }]);
    expect(
      await world.env.client.request('reviews.newComments', { sessionIds: [world.session.id] }),
    ).toEqual([{ sessionId: world.session.id, ids: [], concerns: [], advice: null }]);
    expect(world.alerts).toHaveLength(alerts);
  });

  it('still needs the owner for a comment after the merge, also one before sessionhub saw it', async () => {
    const q = asked();
    await poll([thread('T_1', [q])]);
    const late = comment('late', world.author, 'Can you look at the follow-up?');
    const at = new Date(Date.parse(late.createdAt) - 500).toISOString();
    await poll([thread('T_1', [q])], {
      ...merged(at),
      comments: { totalCount: 1, nodes: [late] },
    });
    idle();
    expect(await shown()).toMatchObject({ state: 'needs_you', attention: '1 new comment' });
  });

  it('drops a question and a wait of the agent from before the merge, and keeps a later one', async () => {
    const q = asked();
    await poll([thread('T_1', [q])]);
    // sessionhub notices the merge after the later question.
    const at = Date.now() - 1000;
    const wait = (since: number) =>
      store().updateSession(world.session.id, {
        state: 'waiting',
        attention: 'the author',
        waitingSince: since,
      });
    ask('Approve it?', at - 500);
    expect(await shown()).toMatchObject({ state: 'needs_you', attention: 'Approve it?' });
    await poll([thread('T_1', [q])], merged(new Date(at).toISOString()));
    const done = { state: 'idle', attention: null, ended: 'merged' };
    expect(await shown()).toEqual(done);
    wait(at - 500);
    expect(await shown()).toEqual(done);
    wait(at + 500);
    expect(await shown()).toMatchObject({ state: 'waiting', attention: 'the author' });
    ask('File a follow-up?', at + 500);
    expect(await shown()).toMatchObject({ state: 'needs_you', attention: 'File a follow-up?' });
  });

  it('keeps a permission prompt after the merge', async () => {
    await poll([], merged(new Date().toISOString()));
    store().updateSession(world.session.id, {
      state: 'needs_you',
      attention: 'Wants to run make',
      attentionKind: 'permission',
    });
    expect(await shown()).toMatchObject({ state: 'needs_you', attention: 'Wants to run make' });
  });

  it('takes an answer of the owner in the chat with the last message, and nothing stays new', async () => {
    await disagreement();
    expect((await view()).newComments).toEqual(['a']);
    await assess({
      concerns: [decide('T_1', { note: 'You accept their reason.' })],
      outcome: 'wait',
      owner_answered: ['T_1'],
    });
    const { concerns, newComments, advice } = await view();
    expect(concerns).toMatchObject([{ group: 'settled' }]);
    expect([newComments, advice]).toEqual([[], null]);
    expect(await shown()).toMatchObject({ state: 'idle' });
  });

  it('keeps what the app reports as seen while the daemon reads the commit of a fix', async () => {
    const { q, a } = await disagreement();
    const other = comment('other', world.author, 'By the way.');
    await poll([thread('T_1', [q, a])], { comments: { totalCount: 1, nodes: [other] } });
    const fix = { commit: 'abc1234', path: 'changed.txt', from_line: 1, line: 2 };
    const assessed = assess({ concerns: [decide('T_1', { fix })], owner_answered: ['T_1'] });
    await new Promise((resume) => setImmediate(resume));
    world.env.daemon.reviewSessions.markSeen(world.session.id, ['other']);
    await assessed;
    expect((await view()).newComments).toEqual([]);
  });

  it('refuses an answer in the chat about something that the message does not have', async () => {
    await disagreement();
    await expect(assess({ concerns: [decide('T_1')], owner_answered: ['T_9'] })).rejects.toThrow(
      'no concern or comment T_9',
    );
    expect((await view()).newComments).toEqual(['a']);
  });
});
