import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import type { AssessmentInput } from './review-follower.ts';

const MINUTE = 60_000;

describe('following a pull request after the review of the owner', manyGitCommands, () => {
  const world = followedReview();
  const { asked, assess, comment, decide, poll, push, record, sends, setFollowing, thread, view } =
    world;

  describe('the message to the agent', () => {
    it('comes only after something happened, with the concerns, the commits and the instructions', async () => {
      const config = await world.env.client.request('config.get', {});
      await world.env.client.request('config.set', {
        config: {
          ...config,
          reviews: {
            ...config.reviews,
            follow: { ...config.reviews.follow, instructions: 'Be strict.' },
          },
        },
      });
      const q = asked();
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q])]);
      expect(sends()).toEqual([]);
      await poll([thread('T_1', [q, comment('a', world.author, 'Done.\nReally.')])]);
      const [text] = sends();
      expect(sends()).toHaveLength(1);
      expect(text).toContain(`- ${world.author} answered in the thread T_1 on changed.txt:2.`);
      expect(text).toContain('T_1 · changed.txt:2 · not resolved');
      expect(text).toContain('owner (the owner): Keep it lower case.');
      expect(text).toContain(`${world.author}: Done.\n  Really.`);
      const { head, base, baseRefName } = record();
      for (const value of [head, base, baseRefName]) expect(text).toContain(value);
      expect(text).not.toContain('git checkout');
      expect(text).toMatch(/The owner's instructions:\nBe strict\.$/);
    });

    it('has each comment of a long thread, and comes again when one in the middle changes', async () => {
      const q = asked();
      const talk = Array.from({ length: 9 }, (_, index) => comment(`a${index}`, world.author));
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, ...talk])]);
      for (const { body } of talk) expect(sends()[0]).toContain(body);
      await assess({ concerns: [decide('T_1')] });
      const changed = { ...talk[2]!, body: 'It was wrong.', lastEditedAt: talk[8]!.createdAt };
      await poll([thread('T_1', [q, ...talk.with(2, changed)])]);
      expect(sends()[1]).toContain(`${world.author}: It was wrong.`);
    });

    it('comes again when the owner rewrites what the agent assessed', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      await assess({ concerns: [decide('T_1')] });
      const rewritten = { ...q, body: 'Make it upper case.', lastEditedAt: a.createdAt };
      await poll([thread('T_1', [rewritten, a])]);
      expect(sends()[1]).toContain('The owner rewrote their comment in the thread T_1');
      expect(sends()[1]).toContain('Make it upper case.');
      await assess({ concerns: [decide('T_1')] });
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'agent' }]);
      await poll([thread('T_1', [rewritten, a])]);
      expect(sends()).toHaveLength(2);
    });

    it('comes again when the owner rewrites an earlier one of their comments in a thread', async () => {
      const [q, a, more] = [
        asked(),
        comment('a', world.author),
        comment('more', 'owner', 'And test it.'),
      ];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a, more])]);
      await assess({ concerns: [decide('T_1')] });
      expect(sends()).toHaveLength(1);
      const rewritten = { ...q, body: 'Make it upper case.', lastEditedAt: more.createdAt };
      await poll([thread('T_1', [rewritten, a, more])]);
      expect(sends()[1]).toContain('The owner rewrote their comment in the thread T_1');
      expect((await view()).concerns).toMatchObject([{ checking: true }]);
    });

    it('comes again when an answer in a thread or a reply of the owner is deleted', async () => {
      const [q, a, more] = [
        asked(),
        comment('a', world.author),
        comment('more', 'owner', 'And test it.'),
      ];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a, more])]);
      await assess({ concerns: [decide('T_1')] });
      await poll([thread('T_1', [q, more])]);
      expect(sends()[1]).toContain('A comment in the thread T_1 was deleted');
      expect((await view()).concerns).toMatchObject([{ checking: true }]);
      await assess({ concerns: [decide('T_1')] });
      await poll([thread('T_1', [q])]);
      expect(sends()).toHaveLength(3);
      await assess({ concerns: [decide('T_1')] });
      await poll([thread('T_1', [q])]);
      expect(sends()).toHaveLength(3);
      expect((await view()).concerns).toMatchObject([{ group: 'settled' }]);
    });

    it('collects what happens during an assessment for the next message', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      const b = comment('b', world.author);
      expect((await poll([thread('T_1', [q, a, b])])).concerns).toMatchObject([{ checking: true }]);
      expect(sends()).toHaveLength(1);
      expect(await assess({ concerns: [decide('T_1')] })).toContain('another message follows');
      expect((await view()).concerns).toMatchObject([{ checking: true }]);
      await poll([thread('T_1', [q, a, b])]);
      expect(sends()).toHaveLength(2);
      expect(await assess({ concerns: [decide('T_1')], outcome: 'approve' })).toBe(
        'Recorded the assessment.',
      );
      await poll([thread('T_1', [q, a, b])]);
      expect(sends()).toHaveLength(2);
    });

    it('goes out again at a later poll when the agent did not take it', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      vi.mocked(world.env.daemon.sessions.deliverToAgent).mockResolvedValueOnce(false);
      await poll([thread('T_1', [q, a])]);
      await poll([thread('T_1', [q, a])]);
      expect(sends()).toHaveLength(2);
      await poll([thread('T_1', [q, a])]);
      expect(sends()).toHaveLength(2);
    });

    it('waits after a push until none follows for five minutes, unless something else happened', async () => {
      const q = asked();
      await poll([thread('T_1', [q])]);
      const head = { headRefOid: push({ 'changed.txt': 'one\ntwo lower\nthree\n' }) };
      expect((await poll([thread('T_1', [q])], head)).concerns).toMatchObject([{ checking: true }]);
      expect(sends()).toEqual([]);
      setFollowing({ headAt: Date.now() - 5 * MINUTE });
      await poll([thread('T_1', [q])], head);
      expect(sends()).toHaveLength(1);
      expect(sends()[0]).toContain(`git checkout --detach ${head.headRefOid}`);
      expect(sends()[0]).toContain('explain_changes');
      expect(sends()[0]).toContain('read_explanations');
      await assess({ concerns: [decide('T_1', { decision: 'waiting' })] });
      const next = { headRefOid: push({ 'changed.txt': 'one\ntwo\nthree\n' }) };
      await poll([thread('T_1', [q, comment('a', world.author)])], next);
      expect(sends()).toHaveLength(2);
    });

    it('tells at the first read what the author did since the review, and waits after a push', async () => {
      const head = { headRefOid: push({ 'changed.txt': 'one\ntwo lower\nthree\n' }) };
      const threads = [thread('T_1', [asked()])];
      await poll(threads, head);
      expect(sends()).toEqual([]);
      const said = comment('c', world.author, 'All of it is fixed.');
      await poll(threads, { ...head, comments: { totalCount: 1, nodes: [said] } });
      expect(sends()).toHaveLength(1);
      expect(sends()[0]).toContain('This is the first message about it.');
      expect(sends()[0]).toContain('New commits arrived');
      expect(sends()[0]).toContain(`${world.author}: All of it is fixed.`);
    });

    it('goes out once when two reads end at the same time', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      vi.mocked(world.env.daemon.sessions.deliverToAgent).mockResolvedValueOnce(false);
      await poll([thread('T_1', [q, a])]);
      expect(sends()).toHaveLength(1);
      const { reviewFollower } = world.env.daemon;
      await Promise.all([
        reviewFollower.tell(world.session.id),
        reviewFollower.tell(world.session.id),
      ]);
      expect(sends()).toHaveLength(2);
    });

    it('comes when the author resolves a thread again that the owner reopened', async () => {
      const q = asked();
      const resolved = [thread('T_1', [q], world.author)];
      await poll([thread('T_1', [q])]);
      await poll(resolved);
      await assess({ concerns: [decide('T_1')] });
      await world.env.client.request('reviews.resolveThread', {
        sessionId: world.session.id,
        threadId: 'T_1',
        resolved: false,
      });
      // The owner decides once more before the next read.
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: 'T_1',
        settled: false,
      });
      await poll([thread('T_1', [q])]);
      expect(sends()).toHaveLength(1);
      await poll(resolved);
      expect(sends()).toHaveLength(2);
      expect(sends()[1]).toContain(`${world.author} resolved the thread T_1`);
    });

    it('does not wait after a push that only merges the base branch', async () => {
      const { fork, git, dir, baseTip } = world.env.repo;
      const q = asked();
      await poll([thread('T_1', [q])]);
      git(fork, 'fetch', '-q', dir, baseTip);
      git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
      git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
      await poll([thread('T_1', [q])], { headRefOid: git(fork, 'rev-parse', 'HEAD') });
      expect(sends()).toHaveLength(1);
      expect(sends()[0]).toContain('changes the same as at the last review');
      expect(sends()[0]).not.toContain('explain_changes');
    });

    it('does not come for a pull request that merged', async () => {
      const q = asked();
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, comment('a', world.author)])], {
        state: 'MERGED',
        merged: true,
      });
      expect(sends()).toEqual([]);
    });
  });

  describe('an assessment', () => {
    it('is refused when it is about other commits, a different base branch, or not every concern', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      const threads = [thread('T_1', [q, a]), thread('T_2', [asked()])];
      await poll(threads);
      const both = [decide('T_1'), decide('T_2')];
      const outdated = { code: 'outdated' };
      await expect(assess({ concerns: both, head: 'c'.repeat(40) })).rejects.toMatchObject(
        outdated,
      );
      await expect(assess({ concerns: both, base: 'c'.repeat(40) })).rejects.toMatchObject(
        outdated,
      );
      await expect(assess({ concerns: both, base_branch: 'next' })).rejects.toMatchObject(outdated);
      await expect(assess({ concerns: [decide('T_1')] })).rejects.toThrow('T_2 (changed.txt:2)');
      await expect(assess({ concerns: [...both, decide('T_9')] })).rejects.toThrow(
        'no concern T_9. The open ones are: T_1, T_2.',
      );
      await expect(
        assess({
          concerns: [decide('T_1'), decide('T_2', { decision: 'waiting' })],
          outcome: 'approve',
        }),
      ).rejects.toThrow('not settled: T_2');
      expect(record().following.assessment).toBeNull();
    });

    it('is refused in a session that reviews nothing', async () => {
      await expect(
        world.env.daemon.reviewFollower.assess('other', {} as AssessmentInput),
      ).rejects.toThrow('This tool works only in a review session.');
    });

    it('is refused before the first review of the owner and after the merge', async () => {
      await expect(assess()).rejects.toThrow('did not submit a review yet');
      await poll([thread('T_1', [asked()])], { state: 'MERGED', merged: true });
      await expect(assess({ concerns: [decide('T_1')] })).rejects.toThrow('merged');
    });

    it('counts when it comes before the delivery of its message ends', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      const answers: string[] = [];
      vi.mocked(world.env.daemon.sessions.deliverToAgent).mockImplementationOnce(
        async (_id, _text, sent) => {
          sent.onSubmitted?.();
          answers.push(await assess({ message: 1, concerns: [decide('T_1')] }));
          return true;
        },
      );
      await poll([thread('T_1', [q, a])]);
      expect(answers).toEqual(['Recorded the assessment.']);
      expect(record().following).toMatchObject({ message: 1, askedAt: null, owedSince: null });
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'agent' }]);
    });

    it('is refused when it answers an older message than the last one', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      expect(sends()[0]).toContain('Give it message 1,');
      setFollowing({ askedAt: Date.now() - 11 * MINUTE });
      await poll([thread('T_1', [q, a, comment('b', world.author, 'Or do you want both?')])]);
      expect(sends()[1]).toContain('Give it message 2,');
      const late = { message: 1, concerns: [decide('T_1')] };
      await expect(assess(late)).rejects.toMatchObject({
        code: 'outdated',
        message: expect.stringContaining('call assess_review with message 2'),
      });
      expect(record().following).toMatchObject({ assessment: null, handled: [] });
      await assess({ message: 2, concerns: [decide('T_1')] });
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'agent' }]);
    });

    it('needs a decision again when the author edits a reply that the owner settled', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q, a])]);
      const settle = { sessionId: world.session.id, id: 'T_1', settled: true };
      await world.env.client.request('reviews.settle', settle);
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
      await assess();
      const edited = { ...a, body: 'Or upper case?', lastEditedAt: a.createdAt };
      await poll([thread('T_1', [q, edited])]);
      expect(sends().at(-1)).toContain('Or upper case?');
      await expect(assess()).rejects.toThrow('T_1');
      await assess({ concerns: [decide('T_1', { decision: 'ask_owner', author_asks: true })] });
      expect((await view()).concerns).toMatchObject([{ group: 'needs_you' }]);
      await world.env.client.request('reviews.settle', settle);
      await poll([thread('T_1', [q, edited])]);
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
    });

    it('needs no decision for what the owner or the agent settled, until it changes', async () => {
      const [q1, q2, a] = [asked(), asked(), comment('a', world.author)];
      await poll([thread('T_1', [q1]), thread('T_2', [q2, a])]);
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: 'T_1',
        settled: true,
      });
      await assess({ concerns: [decide('T_2')], outcome: 'approve' });
      await expect(assess({ outcome: 'approve' })).resolves.toBe('Recorded the assessment.');
      const more = [thread('T_1', [q1]), thread('T_2', [q2, a, comment('b', world.author)])];
      await poll(more);
      await expect(assess({ outcome: 'approve' })).rejects.toThrow('T_2');
    });

    it('shows its note, fix and suggested reply on the concern', async () => {
      const q = asked();
      await poll([thread('T_1', [q, comment('a', world.author)])]);
      const fix = { commit: 'abc1234', path: 'changed.txt', from_line: 1, line: 2 };
      const shown = {
        id: 'T_1',
        kind: 'thread',
        note: 'The text is lower case now.',
        assessedAt: expect.any(Number),
        fix: { commit: 'abc1234', path: 'changed.txt', fromLine: 1, line: 2 },
      };
      const asks = { decision: 'ask_owner' as const, author_asks: true, suggested_reply: 'Yes.' };
      await assess({ concerns: [decide('T_1', { fix, ...asks })] });
      expect((await view()).concerns).toEqual([
        { ...shown, group: 'needs_you', suggestedReply: 'Yes.' },
      ]);
      await assess({ concerns: [decide('T_1', { fix })] });
      expect((await view()).concerns).toEqual([{ ...shown, group: 'settled', settledBy: 'agent' }]);
    });

    it('does not settle what the owner asked for after the message', async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      await poll([thread('T_1', [q, a, comment('more', 'owner', 'Also in the test.')])]);
      await assess({ concerns: [decide('T_1')] });
      expect((await view()).concerns).toEqual([
        { id: 'T_1', kind: 'thread', group: 'waiting', checking: true },
      ]);
    });

    it('is gone after the next review of the owner', async () => {
      await poll([]);
      await assess({ outcome: 'approve', reason: 'All is settled.' });
      expect((await view()).advice).toMatchObject({
        outcome: 'approve',
        reason: 'All is settled.',
      });
      await world.env.client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'comment',
        body: 'One more thing.',
        head: record().head,
      });
      expect((await view()).advice).toBeNull();
    });
  });

  describe('a comment of the owner on the whole pull request', () => {
    const POINT = 'Can we move the retry to the queue?';
    const BODY = `Nice work.\r\n\r\n${POINT}\r\nThe rest is fine.`;
    const own = () => comment('IC_1', 'owner', BODY);
    const withComments = (...nodes: Array<ReturnType<typeof comment>>) => ({
      comments: { totalCount: nodes.length, nodes },
    });
    type Read = AssessmentInput['comments'][number];
    type Listed = Read['points'][number];
    const listed = (patch: Partial<Listed> = {}): Listed => ({
      text: 'Move the retry to the queue.',
      quote: POINT,
      decision: 'waiting',
      author_asks: false,
      answers: [],
      commits: [],
      ...patch,
    });
    const read = (...points: Listed[]): Read => ({ id: 'IC_1', points });
    /** The owner commented, and the agent found one point in the comment. */
    const withPoint = async (patch: Partial<Listed> = {}) => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read(listed(patch))] });
      const { concerns } = await view();
      return { first, id: concerns![0]!.id };
    };
    const edit = (id: string, action: 'remove' | 'restore') =>
      world.env.client.request('reviews.editPoint', { sessionId: world.session.id, id, action });

    it('goes to the agent at once, and each point that the agent lists is a concern', async () => {
      const first = own();
      const before = await poll([], withComments(first));
      expect(before).toMatchObject({ concerns: [], points: [], unreadComments: ['IC_1'] });
      expect(sends()).toHaveLength(1);
      expect(sends()[0]).toContain('IC_1');
      expect(sends()[0]).toContain(POINT);
      await expect(assess()).rejects.toThrow('IC_1');
      await assess({
        comments: [read(listed(), listed({ text: 'Praise.', quote: 'Nice  work.' }))],
      });
      const after = await view();
      expect(after.unreadComments).toEqual([]);
      expect(after.points).toEqual([
        {
          id: expect.any(String),
          commentId: 'IC_1',
          text: 'Move the retry to the queue.',
          quote: POINT,
          by: 'agent',
          since: [],
        },
        expect.objectContaining({ text: 'Praise.' }),
      ]);
      expect(after.concerns).toEqual(
        after.points!.map(({ id }) => ({
          id,
          kind: 'point',
          group: 'waiting',
          assessedAt: expect.any(Number),
        })),
      );
      await poll([], withComments(first));
      expect(sends()).toHaveLength(1);
    });

    it('is read in the overall comment of a review too, and needs an answer without a point', async () => {
      const reviews = {
        nodes: [
          {
            id: 'R_1',
            state: 'COMMENTED',
            body: 'Great work.',
            submittedAt: new Date(world.session.createdAt).toISOString(),
            createdAt: new Date(world.session.createdAt).toISOString(),
            commit: { oid: world.env.repo.head },
            viewerDidAuthor: true,
            author: { login: 'owner', __typename: 'User' },
          },
        ],
      };
      expect((await poll([], { reviews })).unreadComments).toEqual(['R_1']);
      await assess({ comments: [{ id: 'R_1', points: [] }], outcome: 'approve' });
      expect(await view()).toMatchObject({ concerns: [], unreadComments: [] });
    });

    it('is refused with a quote that it does not have, or an id that it does not know', async () => {
      await poll([], withComments(own(), comment('IC_2', world.author, 'Hm.')));
      const wrong = (points: Listed[], id = 'IC_1') => assess({ comments: [{ id, points }] });
      await expect(wrong([listed({ quote: 'Use a queue.' })])).rejects.toThrow('Use a queue.');
      await expect(wrong([], 'IC_2')).rejects.toThrow('IC_2');
      await expect(wrong([listed({ answers: ['IC_1'] })])).rejects.toThrow('IC_1');
      await expect(wrong([listed({ commits: ['abc1234'] })])).rejects.toThrow('abc1234');
      await expect(wrong([listed({ decision: 'settled' })])).rejects.toThrow('note');
      await expect(assess({ comments: [read(listed())], outcome: 'approve' })).rejects.toThrow(
        'Move the retry to the queue.',
      );
      expect(record().following.points).toEqual([]);
    });

    it('does not settle a point that the owner answered after the message', async () => {
      const { first, id } = await withPoint();
      const answer = comment('IC_2', world.author, 'Done.');
      await poll([], withComments(first, answer));
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'Please add a test too.',
      });
      await assess({ concerns: [decide(id)] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
    });

    it('keeps the comments about other things new after a reply about it', async () => {
      const { first, id } = await withPoint();
      await poll([], withComments(first, comment('IC_2', world.author, 'What about the docs?')));
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'Please add a test too.',
      });
      expect((await view()).newComments).toEqual(['IC_2']);
    });

    it('is settled by a reply of the owner that settles it', async () => {
      const { id } = await withPoint();
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'It can stay as it is.',
        settle: true,
      });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled', settledBy: 'you' }]);
    });

    it('is settled by the agent after the owner accepted it in a reply', async () => {
      const { first, id } = await withPoint();
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'It can stay as it is.',
      });
      const { id: replyId, body } = (await view()).host!.comments.at(-1)!;
      await poll([], withComments(first, comment(replyId, 'owner', body)));
      expect(sends().at(-1)).toContain(`The owner replied about the concern ${id}.`);
      expect(sends().at(-1)).toContain('It can stay as it is.');
      await assess({ concerns: [decide(id)] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled', settledBy: 'agent' }]);
    });

    it('gets another decision after the owner answered it with a comment on the host', async () => {
      const { first, id } = await withPoint();
      await poll([], withComments(first, comment('IC_2', world.author, 'Is a cache fine?')));
      const asks = { decision: 'ask_owner', note: 'A cache.', author_asks: true } as const;
      await assess({ concerns: [decide(id, { ...asks, suggested_reply: 'Yes.' })] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'needs_you' }]);
      const all = [first, comment('IC_2', world.author, 'Is a cache fine?')];
      await poll([], withComments(...all, comment('IC_3', 'owner', 'No, use the queue.')));
      expect(sends().at(-1)).toContain('No, use the queue.');
      const comments = [{ id: 'IC_3', points: [] }];
      await expect(assess({ comments })).rejects.toThrow(id);
      await assess({ comments, concerns: [decide(id, { decision: 'waiting' })] });
      const [point] = (await view()).concerns!;
      expect(point).toMatchObject({ id, group: 'waiting' });
      expect(point).not.toHaveProperty('suggestedReply');
    });

    it('needs a decision for its point after each comment of the author, which names what answers it', async () => {
      const { first, id } = await withPoint();
      const answer = comment('IC_2', world.author, 'Done in the last commit.');
      const base = record().base;
      const waiting = await poll([], withComments(first, answer));
      expect(waiting.concerns).toMatchObject([{ id, group: 'waiting', checking: true }]);
      expect(sends()[1]).toContain(id);
      expect(sends()[1]).toContain(`IC_2`);
      await expect(assess()).rejects.toThrow(id);
      const { head } = record();
      const found = { answers: ['IC_2'], commits: [head.slice(0, 8)], note: 'It moved.' };
      await assess({ concerns: [decide(id, found)] });
      const { concerns, points } = await view();
      expect(concerns).toMatchObject([
        { id, group: 'settled', settledBy: 'agent', note: 'It moved.' },
      ]);
      const subject = world.env.repo.git(world.env.repo.dir, 'log', '-1', '--format=%s', head);
      expect(points).toMatchObject([
        {
          since: expect.arrayContaining([
            { kind: 'comment', id: 'IC_2' },
            { kind: 'commit', oid: head, subject, at: expect.any(Number) },
          ]),
        },
      ]);
      expect(base).toBe(record().base);
    });

    it('is read again after an edit, which keeps a point with the same quote', async () => {
      const { first, id } = await withPoint();
      const edited = { ...first, body: `${POINT} Also add a test.` };
      expect((await poll([], withComments(edited))).unreadComments).toEqual(['IC_1']);
      expect(sends()[1]).toContain('edited');
      const test = listed({ text: 'Add a test.', quote: 'Also add a test.' });
      await assess({ comments: [read(listed(), test)] });
      expect((await view()).points).toMatchObject([{ id }, { text: 'Add a test.' }]);
      await poll([], withComments({ ...edited, body: 'Also add a test.' }));
      await assess({ comments: [read(test)] });
      expect((await view()).points).toMatchObject([{ text: 'Add a test.' }]);
      expect((await poll([], withComments())).points).toEqual([]);
    });

    it('keeps two points of the same words apart when it is read again', async () => {
      const first = own();
      await poll([], withComments(first));
      const both = [listed(), listed({ text: 'Say when the queue runs.' })];
      await assess({ comments: [read(...both)] });
      const ids = (await view()).points!.map(({ id }) => id);
      await poll([], withComments({ ...first, body: `${BODY} Thanks.` }));
      await assess({ comments: [read(...both)] });
      expect((await view()).points!.map(({ id }) => id)).toEqual(ids);
      expect(new Set(ids).size).toBe(2);
    });

    it('is still unread when the owner edited it after the message to the agent', async () => {
      const first = own();
      await poll([], withComments(first));
      const { hostData } = world.env.daemon.store.review(world.session.id)!;
      const body = `${BODY} Also add a test.`;
      const comments = hostData.comments.map((each) => ({ ...each, body }));
      world.env.daemon.store.updateReview(world.session.id, {
        hostData: { ...hostData, comments },
      });
      await assess({ comments: [read(listed())] });
      expect(await view()).toMatchObject({ points: [{ quote: POINT }], unreadComments: ['IC_1'] });
      await poll([], withComments({ ...first, body }));
      expect(sends()[1]).toContain('Also add a test.');
    });

    it('gives no concern any more after "Not a concern", also when the agent lists it again', async () => {
      const { first, id } = await withPoint();
      await edit(id, 'remove');
      expect(await view()).toMatchObject({ concerns: [], points: [{ id, removed: true }] });
      const edited = { ...first, body: `${BODY} Thanks.` };
      await poll([], withComments(edited));
      await assess({ comments: [read(listed())], outcome: 'approve' });
      expect(await view()).toMatchObject({ concerns: [], points: [{ id, removed: true }] });
      await edit(id, 'restore');
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
      await expect(edit('point-9', 'remove')).rejects.toMatchObject({ code: 'invalid' });
    });

    it('opens a point that the agent settled when the edited comment asks for more', async () => {
      const { first, id } = await withPoint({ decision: 'settled', note: 'It moved.' });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled' }]);
      await poll([], withComments({ ...first, body: `${BODY} Both retries.` }));
      const comments = [read(listed({ note: 'One of two moved.' }))];
      await expect(assess({ comments, outcome: 'approve' })).rejects.toThrow(id);
      await assess({ comments });
      expect((await view()).concerns).toMatchObject([
        { id, group: 'waiting', note: 'One of two moved.' },
      ]);
    });

    it('does not bring a removed point back with fewer words, and hides no other one', async () => {
      const { first, id } = await withPoint();
      await edit(id, 'remove');
      await poll([], withComments({ ...first, body: `${BODY} Rename the retry.` }));
      const fewer = listed({ text: 'Use the queue.', quote: 'move the retry to the queue' });
      const other = listed({ text: 'Rename the retry.', quote: 'the retry' });
      await assess({ comments: [read(fewer, other)] });
      const { concerns, points } = await view();
      expect(points).toMatchObject([{ id, removed: true }, { text: 'Rename the retry.' }]);
      expect(concerns).toHaveLength(1);
    });

    it('keeps the other point of the same words after "Not a concern"', async () => {
      const first = own();
      await poll([], withComments(first));
      const other = listed({ text: 'Say when the queue runs.' });
      await assess({ comments: [read(listed(), other)] });
      const [removed, kept] = (await view()).points!;
      await edit(removed!.id, 'remove');
      await poll([], withComments({ ...first, body: `${BODY} Thanks.` }));
      await assess({ comments: [read(other)] });
      expect((await view()).concerns).toMatchObject([{ id: kept!.id, group: 'waiting' }]);
    });

    it('is a concern when the owner marks it, and the agent then decides about it', async () => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read()] });
      const mark = (commentId: string) =>
        world.env.client.request('reviews.markConcern', { sessionId: world.session.id, commentId });
      await mark('IC_1');
      await mark('IC_1');
      const marked = await poll([], withComments(first));
      const text = BODY.replaceAll('\r\n', '\n');
      expect(marked.points).toMatchObject([{ commentId: 'IC_1', by: 'you', text, quote: text }]);
      const id = marked.concerns![0]!.id;
      expect(sends()[1]).toContain(id);
      await expect(assess()).rejects.toThrow(id);
      await assess({ concerns: [decide(id)] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled' }]);
      await expect(mark('IC_9')).rejects.toMatchObject({ code: 'invalid' });
    });

    it.each(['agent', 'you'])(
      'needs another decision when its answer is deleted after a settle by %s',
      async (by) => {
        const { first, id } = await withPoint();
        const answer = comment('IC_2', world.author, 'Done.');
        await poll([], withComments(first, answer));
        const found = { answers: ['IC_2'], note: 'They say so.' };
        await assess({ concerns: [decide(id, found)], outcome: 'approve' });
        if (by === 'you')
          await world.env.client.request('reviews.settle', {
            sessionId: world.session.id,
            id,
            settled: true,
          });
        expect(await view()).toMatchObject({
          concerns: [{ id, group: 'settled', settledBy: by }],
          advice: { outcome: 'approve' },
        });
        const after = await poll([], withComments(first));
        expect(after.advice).toBeNull();
        expect(after.concerns).toMatchObject([{ id, checking: true }]);
        const message = sends().at(-1)!;
        expect(message).toContain(`A comment about the concern ${id} was deleted`);
        expect(message).not.toContain('IC_2');
        await expect(assess({ outcome: 'approve' })).rejects.toThrow(id);
        const count = sends().length;
        await assess({ concerns: [decide(id)] });
        await poll([], withComments(first));
        expect(sends()).toHaveLength(count);
        expect((await view()).concerns).toMatchObject([{ id, group: 'settled' }]);
      },
    );

    it('says nothing when a comment that belongs to no request is deleted', async () => {
      const { first } = await withPoint();
      await poll([], withComments(first, comment('IC_2', world.author, 'By the way.')));
      const { concerns } = await view();
      await assess({ concerns: [decide(concerns![0]!.id, { decision: 'waiting' })] });
      const count = sends().length;
      await poll([], withComments(first));
      expect(sends()).toHaveLength(count);
    });

    it('can ask for more after the owner marked it as a whole and said that it is no concern', async () => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read()] });
      await world.env.client.request('reviews.markConcern', {
        sessionId: world.session.id,
        commentId: 'IC_1',
      });
      const { id, quote } = (await view()).points![0]!;
      await edit(id, 'remove');
      await poll([], withComments({ ...first, body: `${BODY} Also add a test.` }));
      expect((await view()).points).toMatchObject([{ id, quote, removed: true }]);
      expect(sends().at(-1)!.split('Also add a test.')).toHaveLength(2);
    });

    it('needs another decision after an edit when the owner marked it as a whole', async () => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read()] });
      await world.env.client.request('reviews.markConcern', {
        sessionId: world.session.id,
        commentId: 'IC_1',
      });
      await poll([], withComments(first));
      const { id } = (await view()).concerns![0]!;
      await assess({ concerns: [decide(id)] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled' }]);
      const edited = { ...first, body: `${BODY} Also add a test.` };
      expect((await poll([], withComments(edited))).concerns).toMatchObject([{ checking: true }]);
      await expect(assess({ comments: [read()] })).rejects.toThrow(id);
      const waiting = decide(id, { decision: 'waiting', note: 'No test yet.' });
      await assess({ comments: [read()], concerns: [waiting] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
    });

    it('still gives its points after the owner took back the mark on the whole comment', async () => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read()] });
      await world.env.client.request('reviews.markConcern', {
        sessionId: world.session.id,
        commentId: 'IC_1',
      });
      await edit((await view()).concerns![0]!.id, 'remove');
      await poll([], withComments({ ...first, body: `${BODY} Thanks.` }));
      await assess({ comments: [read(listed())] });
      const { concerns, points } = await view();
      expect(concerns).toHaveLength(1);
      expect(points).toContainEqual(
        expect.objectContaining({ id: concerns![0]!.id, quote: POINT }),
      );
    });

    it('needs the owner after the author deleted the answer to it, until the agent looked', async () => {
      const { first, id } = await withPoint();
      await poll([], withComments(first, comment('IC_2', world.author, 'Not now.')));
      const found = { decision: 'ask_owner' as const, note: 'They want to wait.' };
      await assess({ concerns: [decide(id, { ...found, answers: ['IC_2'] })] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'needs_you' }]);
      const { concerns } = await poll([], withComments(first));
      expect(concerns).toMatchObject([{ id, group: 'needs_you', checking: true }]);
    });

    it('is settled and answered by the owner, with a comment that quotes their words', async () => {
      const { first, id } = await withPoint();
      const settle = (settled: boolean) =>
        world.env.client.request('reviews.settle', { sessionId: world.session.id, id, settled });
      await settle(true);
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
      await poll([], withComments(first, comment('IC_2', world.author)));
      expect((await view()).concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
      await assess();
      await settle(false);
      expect((await view()).concerns).toMatchObject([{ group: 'waiting' }]);
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'Later is fine.',
      });
      const { host, points, unreadComments } = await view();
      expect(unreadComments).toEqual([]);
      const reply = host!.comments.at(-1)!;
      expect(reply.body).toBe(`> ${POINT}\n\nLater is fine.`);
      expect(points![0]!.since).toEqual([{ kind: 'comment', id: reply.id }]);
      const written = comment(reply.id, 'owner', reply.body);
      await poll([], withComments(first, written, comment('IC_3', world.author, 'Thanks.')));
      expect(sends().at(-1)).toContain('Later is fine.');
      expect(sends().at(-1)).not.toContain('Read these comments');
    });

    it('gets a reply that quotes only its start when the whole text is too long for the host', async () => {
      const long = { ...own(), body: `${POINT}\n${'More words.\n'.repeat(6_000)}` };
      await poll([], withComments(long));
      await assess({ comments: [read()] });
      await world.env.client.request('reviews.markConcern', {
        sessionId: world.session.id,
        commentId: 'IC_1',
      });
      const { id } = (await view()).concerns![0]!;
      await world.env.client.request('reviews.reply', {
        sessionId: world.session.id,
        target: { kind: 'point', id },
        body: 'Later is fine.',
      });
      const reply = (await view()).host!.comments.at(-1)!;
      expect(reply.body).toBe(`> @owner: ${POINT}\n\nLater is fine.`);
    });

    it('goes back to the agent when the owner undoes a wrong match', async () => {
      const { first, id } = await withPoint();
      const answer = comment('IC_2', world.author);
      await poll([], withComments(first, answer));
      const found = decide(id, { answers: ['IC_2'] });
      await assess({ concerns: [found] });
      const undo = (commentId: string) =>
        world.env.client.request('reviews.editPoint', {
          sessionId: world.session.id,
          id,
          action: 'unmatch',
          commentId,
        });
      await undo('IC_2');
      expect(await view()).toMatchObject({
        concerns: [{ id, group: 'waiting' }],
        points: [{ since: [] }],
      });
      await poll([], withComments(first, answer));
      expect(sends()).toHaveLength(3);
      await assess({ concerns: [found] });
      expect((await view()).points).toMatchObject([{ since: [] }]);
      await expect(undo('IC_9')).rejects.toMatchObject({ code: 'invalid' });
    });

    it('is open again when the owner undoes a match after they settled it', async () => {
      const { first, id } = await withPoint();
      const answer = comment('IC_2', world.author);
      await poll([], withComments(first, answer));
      await assess({ concerns: [decide(id, { answers: ['IC_2'] })] });
      const target = { sessionId: world.session.id, id };
      await world.env.client.request('reviews.settle', { ...target, settled: true });
      await world.env.client.request('reviews.editPoint', {
        ...target,
        action: 'unmatch',
        commentId: 'IC_2',
      });
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
      await poll([], withComments(first, answer));
      await expect(assess()).rejects.toThrow(id);
    });

    it('needs another decision after the owner restores or marks it again', async () => {
      const { first, id } = await withPoint({ decision: 'settled', note: 'It moved.' });
      await edit(id, 'remove');
      await edit(id, 'restore');
      expect((await view()).concerns).toEqual([{ id, kind: 'point', group: 'waiting' }]);
      await poll([], withComments(first));
      await expect(assess({ outcome: 'approve' })).rejects.toThrow(id);
      await assess({ concerns: [decide(id)] });
      await edit(id, 'remove');
      const mark = () =>
        world.env.client.request('reviews.markConcern', {
          sessionId: world.session.id,
          commentId: 'IC_1',
        });
      await mark();
      await poll([], withComments(first));
      const [marked] = (await view()).concerns!;
      await assess({ concerns: [decide(marked!.id)] });
      await edit(marked!.id, 'remove');
      await mark();
      expect((await view()).concerns).toMatchObject([{ id: marked!.id, group: 'waiting' }]);
    });

    it('is open again after "Not a concern" and back, also when the owner settled it', async () => {
      const { first, id } = await withPoint();
      const settle = (point: string) =>
        world.env.client.request('reviews.settle', {
          sessionId: world.session.id,
          id: point,
          settled: true,
        });
      const mark = () =>
        world.env.client.request('reviews.markConcern', {
          sessionId: world.session.id,
          commentId: 'IC_1',
        });
      await settle(id);
      await edit(id, 'remove');
      await edit(id, 'restore');
      expect((await view()).concerns).toEqual([{ id, kind: 'point', group: 'waiting' }]);
      await edit(id, 'remove');
      await mark();
      const whole = (await view()).concerns![0]!.id;
      await settle(whole);
      await edit(whole, 'remove');
      await mark();
      expect((await view()).concerns).toEqual([{ id: whole, kind: 'point', group: 'waiting' }]);
      await poll([], withComments(first));
      await expect(assess({ outcome: 'approve' })).rejects.toThrow(whole);
    });

    it('is open again after an edit when the owner marked and settled it as a whole', async () => {
      const first = own();
      await poll([], withComments(first));
      await assess({ comments: [read()] });
      await world.env.client.request('reviews.markConcern', {
        sessionId: world.session.id,
        commentId: 'IC_1',
      });
      const { id } = (await view()).concerns![0]!;
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id,
        settled: true,
      });
      const answer = comment('IC_2', world.author);
      expect((await poll([], withComments(first, answer))).concerns).toMatchObject([
        { id, group: 'settled', settledBy: 'you' },
      ]);
      await assess();
      await poll([], withComments({ ...first, body: `${BODY} Also add a test.` }, answer));
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
      await expect(assess({ comments: [read()], outcome: 'approve' })).rejects.toThrow(id);
    });

    it('stays when the owner restores it while the agent reads the edited comment without it', async () => {
      const { first, id } = await withPoint();
      await edit(id, 'remove');
      const edited = { ...first, body: `${BODY} Thanks.` };
      await poll([], withComments(edited));
      await edit(id, 'restore');
      await assess({ comments: [read()], outcome: 'approve' });
      expect((await view()).concerns).toEqual([{ id, kind: 'point', group: 'waiting' }]);
      await poll([], withComments(edited));
      expect(sends().at(-1)).toContain(id);
      await expect(assess({ outcome: 'approve' })).rejects.toThrow(id);
    });

    it('stays when the owner opens it again while the agent reads the edited comment without it', async () => {
      const { first, id } = await withPoint();
      const settle = (settled: boolean) =>
        world.env.client.request('reviews.settle', { sessionId: world.session.id, id, settled });
      await settle(true);
      await poll([], withComments({ ...first, body: `${BODY} Thanks.` }));
      await settle(false);
      await assess({ comments: [read()], outcome: 'approve' });
      expect((await view()).concerns).toMatchObject([{ id, group: 'waiting' }]);
    });

    it('is not settled by an answer from before the owner undid a match', async () => {
      const { first, id } = await withPoint();
      const [wrong, next] = [
        comment('IC_2', world.author),
        comment('IC_3', world.author, 'Pushed.'),
      ];
      await poll([], withComments(first, wrong));
      await assess({ concerns: [decide(id, { decision: 'waiting', answers: ['IC_2'] })] });
      await poll([], withComments(first, wrong, next));
      await world.env.client.request('reviews.editPoint', {
        sessionId: world.session.id,
        id,
        action: 'unmatch',
        commentId: 'IC_2',
      });
      await assess({ concerns: [decide(id)], outcome: 'approve' });
      expect(await view()).toMatchObject({ advice: null, concerns: [{ id, group: 'waiting' }] });
      await poll([], withComments(first, wrong, next));
      expect(sends().at(-1)).toContain(id);
      await expect(assess()).rejects.toThrow(id);
    });

    it('is not settled by an answer from before the owner opened it again', async () => {
      const { first, id } = await withPoint({ decision: 'settled', note: 'It moved.' });
      const answer = comment('IC_2', world.author);
      await poll([], withComments(first, answer));
      const target = { sessionId: world.session.id, id };
      await world.env.client.request('reviews.settle', { ...target, settled: false });
      await assess({ concerns: [decide(id)], outcome: 'approve' });
      expect(await view()).toMatchObject({ advice: null, concerns: [{ id, group: 'waiting' }] });
      await poll([], withComments(first, answer, comment('IC_3', world.author, 'Pushed.')));
      await assess({ concerns: [decide(id)] });
      expect((await view()).concerns).toMatchObject([{ id, group: 'settled' }]);
    });

    it('leaves no question about a point that the owner settled', async () => {
      await poll([], withComments(own()));
      await assess({
        comments: [read(listed({ decision: 'ask_owner', note: 'Now or later?' }))],
        outcome: 'ask_owner',
        author_done: true,
      });
      const [found] = (await view()).concerns!;
      expect(found!.group).toBe('needs_you');
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: found!.id,
        settled: true,
      });
      expect((await view()).advice).toBeNull();
    });

    it('notifies again when the agent asks again after the owner edited the comment', async () => {
      const ask = (note: string) => ({ decision: 'ask_owner' as const, author_asks: true, note });
      const { first } = await withPoint(ask('Is a queue needed?'));
      await view();
      expect(world.alerts).toHaveLength(1);
      await poll([], withComments({ ...first, body: `${BODY} The retry blocks.` }));
      expect(world.alerts).toHaveLength(1);
      await assess({ comments: [read(listed(ask('It no longer blocks. Is a queue needed?')))] });
      await view();
      expect(world.alerts.map(({ body }) => body)).toEqual([
        'Is a queue needed?',
        'It no longer blocks. Is a queue needed?',
      ]);
    });

    it('notifies the owner of a question about its point, once', async () => {
      const { first, id } = await withPoint();
      await poll([], withComments(first, comment('IC_2', world.author, 'Now or later?')));
      const asks = {
        decision: 'ask_owner' as const,
        note: 'They ask when.',
        author_asks: true,
        answers: ['IC_2'],
      };
      await assess({ concerns: [decide(id, asks)], outcome: 'ask_owner' });
      await assess({ concerns: [decide(id, asks)], outcome: 'ask_owner' });
      await view();
      expect(world.alerts).toHaveLength(1);
      expect(world.alerts[0]).toMatchObject({
        title: expect.stringContaining('your concern needs you'),
        body: 'They ask when.',
        review: { concerns: [id], comments: [{ id: 'IC_2' }] },
      });
    });
  });

  describe('a new review of the owner while the agent works on a message', () => {
    // Without the read that follows a Submit in the app.
    const submit = () =>
      world.env.daemon.reviewSessions.submit({
        sessionId: world.session.id,
        event: 'comment',
        body: 'One more thing.',
        head: record().head,
      });
    const waiting = async () => {
      const [q, a] = [asked(), comment('a', world.author)];
      await poll([thread('T_1', [q])]);
      return [thread('T_1', [q, a])];
    };
    const late = { message: 1, concerns: [decide('T_1')], outcome: 'approve' as const };

    it('refuses the answer to that message, and sends another one at once', async () => {
      const threads = await waiting();
      await poll(threads);
      await submit();
      await expect(assess(late)).rejects.toMatchObject({
        code: 'outdated',
        message: expect.stringContaining('submitted another review'),
      });
      expect(await view()).toMatchObject({ advice: null, concerns: [{ checking: true }] });
      await poll(threads);
      expect(sends()).toHaveLength(2);
      expect(sends()[1]).toContain('- The owner submitted another review.');
      expect(sends()[1]).toContain('T_1 · changed.txt:2 · not resolved');
      await assess({ ...late, message: 2 });
      expect((await view()).advice).toMatchObject({ outcome: 'approve' });
    });

    it('does the same for a review that the owner sent on the host', async () => {
      const threads = await waiting();
      await poll(threads);
      const own = (id: string) => ({
        id,
        state: 'CHANGES_REQUESTED',
        body: 'See below.',
        submittedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        commit: { oid: world.env.repo.head },
        viewerDidAuthor: true,
        author: { login: 'owner', __typename: 'User' },
      });
      await poll(threads, { reviews: { nodes: [own('R_1'), own('R_2')] } });
      expect(sends()).toHaveLength(2);
      expect(sends()[1]).toContain('- The owner submitted another review.');
      await expect(assess(late)).rejects.toMatchObject({ code: 'outdated' });
    });

    it('holds back a message that still waits for its turn', async () => {
      const threads = await waiting();
      const ready: Array<boolean | undefined> = [];
      vi.mocked(world.env.daemon.sessions.deliverToAgent).mockImplementationOnce(
        async (_id, _text, sent) => {
          ready.push(sent.ready?.());
          await submit();
          ready.push(sent.ready?.());
          return false;
        },
      );
      await poll(threads);
      expect(ready).toEqual([true, false]);
      await poll(threads);
      expect(sends()[1]).toContain('Give it message 1,');
    });

    it('sends another message when the first one was on its way already', async () => {
      const threads = await waiting();
      vi.mocked(world.env.daemon.sessions.deliverToAgent).mockImplementationOnce(
        async (_id, _text, sent) => {
          await submit();
          sent.onSubmitted?.();
          return true;
        },
      );
      await poll(threads);
      await expect(assess(late)).rejects.toMatchObject({ code: 'outdated' });
      await poll(threads);
      expect(sends()[1]).toContain('- The owner submitted another review.');
    });

    it('sends no message when nothing waits for an answer, except after a refused one', async () => {
      const threads = await waiting();
      await poll(threads);
      await assess({ ...late, outcome: 'wait' });
      await submit();
      await poll(threads);
      expect(sends()).toHaveLength(1);
      await expect(assess(late)).rejects.toMatchObject({ code: 'outdated' });
      await poll(threads);
      expect(sends()).toHaveLength(2);
    });
  });

  it('waits for nothing any more when the author takes a push back before the message', async () => {
    await poll([]);
    await poll([], { headRefOid: push({ 'added.txt': 'one\n' }) });
    expect(record().following.owedSince).not.toBeNull();
    await poll([]);
    expect(sends()).toEqual([]);
    expect(record().following.owedSince).toBeNull();
  });

  it('tells the agent of a new base branch from right after the first Submit', async () => {
    const first = push({ 'added.txt': 'one\n' });
    const head = { headRefOid: push({ 'more.txt': 'two\n' }), reviews: { nodes: [] } };
    await poll([], head);
    // Without the read that follows a Submit in the app.
    await world.env.daemon.reviewSessions.submit({
      sessionId: world.session.id,
      event: 'comment',
      body: 'Looks fine so far.',
      head: head.headRefOid,
    });
    await poll([], { ...head, baseRefName: 'develop', baseRefOid: first });
    expect(record()).toMatchObject({ base: first, baseRefName: 'develop' });
    expect(sends().at(-1)).toContain('The base branch changed from main to develop.');
  });

  describe('a notification', () => {
    const answered = async () => {
      const [q, a] = [asked(), comment('a', world.author, 'Do you mean this?')];
      await poll([thread('T_1', [q])]);
      const threads = [thread('T_1', [q, a])];
      await poll(threads);
      return threads;
    };

    it('waits for the agent, and comes once for a question of the author', async () => {
      const threads = await answered();
      await view();
      expect(world.alerts).toEqual([]);
      const question = decide('T_1', {
        decision: 'ask_owner',
        note: 'They ask which text you mean.',
        author_asks: true,
      });
      await assess({ concerns: [question], outcome: 'ask_owner' });
      await poll(threads);
      await assess({ concerns: [question], outcome: 'ask_owner' });
      await view();
      expect(world.alerts).toEqual([
        {
          sessionId: world.session.id,
          title: expect.stringMatching(/ #1: your concern on changed\.txt needs you$/),
          body: 'They ask which text you mean.',
          review: {
            comments: [{ id: 'a', entry: { kind: 'sent', id: 'R_1' } }],
            concerns: ['T_1'],
          },
        },
      ]);
      world.env.daemon.store.updateSession(world.session.id, { state: 'idle' });
      const [shown] = world.env.daemon.reviewSessions.asShown([
        world.env.daemon.store.getSession(world.session.id)!,
      ]);
      expect([shown!.state, shown!.attention]).toEqual(['needs_you', '1 concern needs you']);
    });

    it.each(['the app', 'GitHub'])(
      'does not come for a reply of the owner from %s, which the agent hears of',
      async (from) => {
        const threads = await answered();
        await assess({ concerns: [decide('T_1', { decision: 'ask_owner', note: 'It differs.' })] });
        await view();
        expect(world.alerts).toHaveLength(1);
        const body = 'This is fine for me.';
        if (from === 'the app')
          await world.env.client.request('reviews.reply', {
            sessionId: world.session.id,
            target: { kind: 'thread', threadId: 'T_1' },
            body,
          });
        const posted = record().hostThreads[0]!.comments[2];
        const reply = comment(posted?.id ?? 'r', 'owner', body);
        const replied = [thread('T_1', [...threads[0]!.comments.nodes, reply])];
        const { concerns } = await poll(replied);
        expect(concerns).toMatchObject([{ id: 'T_1', group: 'waiting', checking: true }]);
        expect(sends()).toHaveLength(2);
        expect(sends()[1]).toContain('The owner replied in the thread T_1 on changed.txt:2.');
        expect(sends()[1]).toContain(body);
        await assess({ concerns: [decide('T_1')], outcome: 'approve' });
        await poll(replied);
        expect((await view()).concerns).toMatchObject([
          { id: 'T_1', group: 'settled', settledBy: 'agent' },
        ]);
        expect(sends()).toHaveLength(2);
        expect(world.alerts.slice(1)).toMatchObject([
          { title: expect.stringMatching(/: Ready to approve$/) },
        ]);
      },
    );

    it('tells the agent nothing of an older reply when the owner reopens the concern', async () => {
      const both = [
        thread('T_1', [asked()]),
        thread('T_2', [comment('q2', 'owner', 'Rename it.')]),
      ];
      await poll(both);
      const push = { headRefOid: world.push({ 'other.txt': 'one\n' }) };
      setFollowing({ headAt: 0 });
      await poll(both, push);
      setFollowing({ headAt: 0 });
      await poll(both, push);
      const waiting = { decision: 'waiting' } as const;
      await assess({ concerns: [decide('T_1', waiting), decide('T_2', waiting)] });
      const count = sends().length;
      const { client } = world.env;
      const sessionId = world.session.id;
      const target = { kind: 'thread', threadId: 'T_1' } as const;
      await client.request('reviews.reply', { sessionId, target, body: 'Fine.', settle: true });
      const posted = record().hostThreads[0]!.comments[1]!;
      const replied = [thread('T_1', [asked(), comment(posted.id, 'owner', 'Fine.')]), both[1]!];
      await poll(replied, push);
      await client.request('reviews.settle', { sessionId, id: 'T_1', settled: false });
      await poll(replied, push);
      expect((await view()).concerns).toMatchObject([{ group: 'waiting' }, { group: 'waiting' }]);
      expect(sends()).toHaveLength(count);
    });

    it('tells nothing of an older reply either when the concern opens while the agent works', async () => {
      const second = comment('q2', 'owner', 'Rename it.');
      const both = [thread('T_1', [asked()]), thread('T_2', [second])];
      await poll(both);
      both[1] = thread('T_2', [second, comment('a2', world.author, 'Renamed.')]);
      await poll(both);
      const count = sends().length;
      const { client } = world.env;
      const sessionId = world.session.id;
      const target = { kind: 'thread', threadId: 'T_1' } as const;
      await client.request('reviews.reply', { sessionId, target, body: 'Fine.', settle: true });
      const posted = record().hostThreads[0]!.comments[1]!;
      both[0] = thread('T_1', [asked(), comment(posted.id, 'owner', 'Fine.')]);
      await poll(both);
      await client.request('reviews.settle', { sessionId, id: 'T_1', settled: false });
      await poll(both);
      expect(await assess({ concerns: [decide('T_2')] })).toBe('Recorded the assessment.');
      await poll(both);
      expect(count).toBe(1);
      expect(sends()).toHaveLength(count);
    });

    it('does not come for a reply that asks for more, also in a resolved thread', async () => {
      const [q, a] = [asked(), comment('a', world.author, 'Done.')];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a], world.author)]);
      await assess({ concerns: [decide('T_1', { decision: 'ask_owner', note: 'It differs.' })] });
      const more = [thread('T_1', [q, a, comment('r', 'owner', 'Add a test.')], world.author)];
      await poll(more);
      await assess({ concerns: [decide('T_1', { decision: 'waiting', note: 'No test yet.' })] });
      await poll(more);
      expect((await view()).concerns).toMatchObject([{ group: 'waiting', note: 'No test yet.' }]);
      expect(world.alerts).toHaveLength(1);
    });

    it('leaves the decision with the owner when the author deletes the answer', async () => {
      const [{ comments }] = (await answered()) as [ReturnType<typeof thread>];
      const differs = decide('T_1', { decision: 'ask_owner', note: 'It differs.' });
      await assess({ concerns: [differs] });
      const deleted = [thread('T_1', [comments.nodes[0]!])];
      const checking = { id: 'T_1', group: 'needs_you', checking: true };
      expect((await poll(deleted)).concerns).toMatchObject([checking]);
      await assess({ concerns: [differs] });
      expect((await poll(deleted)).concerns).toMatchObject([{ group: 'waiting', held: true }]);
    });

    it('leaves the decision with the owner when the answer goes while the agent assesses it', async () => {
      const [{ comments }] = (await answered()) as [ReturnType<typeof thread>];
      const open = thread('T_2', [comment('q2', 'owner', 'Rename it.')]);
      await poll([thread('T_1', comments.nodes), open]);
      await poll([thread('T_1', [comments.nodes[0]!]), open]);
      const waiting = decide('T_2', { decision: 'waiting' });
      const differs = decide('T_1', { decision: 'ask_owner', note: 'It differs.' });
      await assess({ concerns: [differs, waiting], outcome: 'ask_owner' });
      expect((await view()).concerns).toMatchObject([
        { id: 'T_1', group: 'needs_you', checking: true },
        { id: 'T_2', group: 'waiting' },
      ]);
    });

    it('still counts as a decision that waits while the agent checks a push', async () => {
      const threads = [thread('T_1', [asked()])];
      await poll(threads);
      await poll(threads, { headRefOid: world.push({ 'other.txt': 'one\n' }) });
      setFollowing({ headAt: 0 });
      await poll(threads);
      await assess({ concerns: [decide('T_1', { decision: 'ask_owner', note: 'It differs.' })] });
      const headRefOid = world.push({ 'other.txt': 'two\n' });
      expect((await poll(threads, { headRefOid })).concerns).toMatchObject([
        { id: 'T_1', group: 'waiting', held: true, checking: true },
      ]);
    });

    it('comes once for a decision that the author answered, while another concern has no answer', async () => {
      const threads = await answered();
      const both = [...threads, thread('T_2', [comment('q2', 'owner', 'Rename it.')])];
      await poll(both);
      setFollowing({ headAt: Date.now() });
      const differs = decide('T_1', { decision: 'ask_owner', note: 'The fix differs.' });
      const open = decide('T_2', { decision: 'waiting', note: 'Nothing yet.' });
      await assess({ concerns: [differs, open], outcome: 'ask_owner' });
      await poll(both);
      expect((await view()).concerns).toMatchObject([
        { id: 'T_1', group: 'needs_you' },
        { id: 'T_2', group: 'waiting' },
      ]);
      const { following } = record();
      setFollowing({ assessment: { ...following.assessment!, authorDone: true } });
      await poll(both);
      expect(world.alerts.map(({ body }) => body)).toEqual(['The fix differs.']);
    });

    it('about a thread that the author resolved in silence names the concern, and no comment', async () => {
      const q = asked();
      await poll([thread('T_1', [q])]);
      const resolved = [thread('T_1', [q], world.author)];
      await poll(resolved);
      setFollowing({ headAt: Date.now() - 30 * MINUTE });
      await assess({ concerns: [decide('T_1', { decision: 'ask_owner' })], outcome: 'ask_owner' });
      await poll(resolved);
      expect(world.alerts).toMatchObject([{ review: { comments: [], concerns: ['T_1'] } }]);
      const waiting = () =>
        world.env.client.request('reviews.newComments', { sessionIds: [world.session.id] });
      expect(await waiting()).toEqual([
        { sessionId: world.session.id, ids: [], concerns: ['T_1'], advice: 'ask_owner' },
      ]);
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: 'T_1',
        settled: true,
      });
      expect(await waiting()).toEqual([
        { sessionId: world.session.id, ids: [], concerns: [], advice: null },
      ]);
    });

    it('comes for a question on the whole pull request while a concern needs the owner already', async () => {
      const threads = await answered();
      const question = decide('T_1', { decision: 'ask_owner', author_asks: true });
      await assess({ concerns: [question], outcome: 'ask_owner' });
      await poll(threads);
      expect(world.alerts).toHaveLength(1);
      const nodes = [comment('IC_1', world.author, 'Can this wait for the next release?')];
      const patch = { comments: { totalCount: 1, nodes } };
      await poll(threads, patch);
      const reason = 'They ask if it can wait.';
      await assess({ concerns: [question], outcome: 'ask_owner', author_asks: true, reason });
      await poll(threads, patch);
      expect(world.alerts.slice(1)).toEqual([
        {
          sessionId: world.session.id,
          title: expect.stringMatching(/: Your decision$/),
          body: reason,
          tab: 'reviews',
          advice: 'ask_owner',
        },
      ]);
    });

    it('comes once for each question on the whole pull request, also after a later message', async () => {
      const talk = (...nodes: Array<ReturnType<typeof comment>>) => ({
        comments: { totalCount: nodes.length, nodes },
      });
      const first = comment('IC_1', world.author, 'Can this wait for the next release?');
      const ask = (reason: string) => assess({ outcome: 'ask_owner', author_asks: true, reason });
      await poll([], talk(first));
      await ask('They ask if it can wait.');
      const second = talk(first, comment('IC_2', world.author, 'And who writes the docs?'));
      await poll([], second);
      await poll([], second);
      expect(sends()).toHaveLength(2);
      expect(world.alerts.map(({ body }) => body)).toEqual(['They ask if it can wait.']);
      await ask('They ask who writes the docs.');
      await poll([], second);
      expect(world.alerts.map(({ body }) => body)).toEqual([
        'They ask if it can wait.',
        'They ask who writes the docs.',
      ]);
    });

    it('does not come for a question that the owner answered while the agent worked', async () => {
      const asks = comment('IC_1', world.author, 'Can this wait for the next release?');
      const talk = (...nodes: Array<ReturnType<typeof comment>>) => ({
        comments: { totalCount: nodes.length, nodes },
      });
      await poll([], talk(asks));
      expect(sends()).toHaveLength(1);
      const answers = talk(asks, comment('IC_2', 'owner', 'Yes, it can.'));
      await poll([], answers);
      world.env.daemon.store.updateReview(world.session.id, {
        hostData: {
          ...record().hostData,
          comments: record().hostData.comments.map((each) => ({
            ...each,
            createdAt: Date.now() - 1,
          })),
        },
      });
      await assess({ outcome: 'ask_owner', author_asks: true, reason: 'They ask if it can wait.' });
      expect((await view()).advice).toBeNull();
      expect(world.alerts).toEqual([]);
    });

    it('does not come for a concern that the owner settled while the agent worked', async () => {
      await answered();
      await world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: 'T_1',
        settled: true,
      });
      await assess({ concerns: [decide('T_1', { decision: 'ask_owner' })], outcome: 'ask_owner' });
      setFollowing({ headAt: Date.now() - 30 * MINUTE });
      expect((await view()).advice).toBeNull();
      expect(world.alerts).toEqual([]);
    });

    it('does not come for an answer that the agent settled', async () => {
      const threads = await answered();
      await assess({ concerns: [decide('T_1')] });
      await poll(threads);
      expect(world.alerts).toEqual([]);
    });

    /** Lets the ten minutes go by in which a comment waits for the agent. */
    const waitTenMinutes = () => {
      const held = Object.entries(record().following.held);
      setFollowing({ held: Object.fromEntries(held.map(([id, at]) => [id, at - 10 * MINUTE])) });
    };

    it('comes for the comment itself when the agent does not answer in ten minutes', async () => {
      const threads = await answered();
      waitTenMinutes();
      await poll(threads);
      expect(world.alerts).toMatchObject([
        { title: expect.stringMatching(/ answered on changed\.txt$/), body: 'Do you mean this?' },
      ]);
      const attention = () => {
        const [shown] = world.env.daemon.reviewSessions.asShown([
          world.env.daemon.store.getSession(world.session.id)!,
        ]);
        return shown!.attention;
      };
      world.env.daemon.store.updateSession(world.session.id, { state: 'idle' });
      await poll(threads);
      expect(attention()).toBe('1 new comment');
      await assess({ concerns: [decide('T_1')] });
      expect(attention()).toBeNull();
    });

    it('comes for an edit of a comment that the agent assessed and that the owner did not see', async () => {
      const [q, a] = [asked(), comment('a', world.author, 'Done.')];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      waitTenMinutes();
      await poll([thread('T_1', [q, a])]);
      await assess({ concerns: [decide('T_1')] });
      const edited = { ...a, body: 'I cannot do this.', lastEditedAt: a.createdAt };
      await poll([thread('T_1', [q, edited])]);
      expect(sends()).toHaveLength(2);
      expect(world.alerts.map(({ body }) => body)).toEqual(['Done.']);
      waitTenMinutes();
      await poll([thread('T_1', [q, edited])]);
      expect(world.alerts.map(({ body }) => body)).toEqual(['Done.', 'I cannot do this.']);
    });

    it('comes for an edit that arrived while the agent worked on the text before it', async () => {
      const [q, a] = [asked(), comment('a', world.author, 'Done.')];
      await poll([thread('T_1', [q])]);
      await poll([thread('T_1', [q, a])]);
      waitTenMinutes();
      const edited = { ...a, body: 'I cannot do this.', lastEditedAt: a.createdAt };
      await poll([thread('T_1', [q, edited])]);
      await assess({ concerns: [decide('T_1')] });
      expect(world.alerts).toEqual([]);
      waitTenMinutes();
      await poll([thread('T_1', [q, edited])]);
      expect(world.alerts.map(({ body }) => body)).toEqual(['I cannot do this.']);
    });

    it('says that a new review is due only once the author is done', async () => {
      await poll([]);
      setFollowing({ headAt: Date.now() });
      await assess({ outcome: 'review_again', reason: 'The retry is new.' });
      await view();
      expect(world.alerts).toEqual([]);
      setFollowing({ headAt: Date.now() - 30 * MINUTE });
      await poll([]);
      await poll([]);
      expect(world.alerts).toEqual([
        {
          sessionId: world.session.id,
          title: expect.stringMatching(/: Review again$/),
          body: 'The retry is new.',
          tab: 'changes',
          advice: 'review_again',
        },
      ]);
    });

    it('says that the pull request is ready to approve, and never late', async () => {
      const config = await world.env.client.request('config.get', {});
      const { notifications } = config.reviews;
      const enable = (enabled: boolean) =>
        world.env.client.request('config.set', {
          config: {
            ...config,
            reviews: { ...config.reviews, notifications: { ...notifications, enabled } },
          },
        });
      await enable(false);
      await poll([]);
      await assess({ outcome: 'approve', reason: 'All is settled.' });
      await enable(true);
      await poll([]);
      expect(world.alerts).toEqual([]);
      const head = { headRefOid: push({ 'added.txt': 'new\nmore\n' }) };
      await poll([], head);
      await assess({ outcome: 'approve', reason: 'All is settled.' });
      await view();
      expect(world.alerts).toMatchObject([
        { title: expect.stringMatching(/: Ready to approve$/), tab: 'reviews' },
      ]);
    });
  });
});
