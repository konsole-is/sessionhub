import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewPermission } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { followedReview } from '../../test/followed-review.ts';
import { reviewDaemon } from '../../test/review-daemon.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';
import { textId } from '../sessions/text-id.ts';
import { afterReview, NOT_FOLLOWED } from './following.ts';

const LABEL = '[Fake Autoreview]\n\n';

describe('autoreview', manyGitCommands, () => {
  const world = followedReview();
  const { answer, assess, comment, ownReviews, poll, push, record, sends, thread, view } = world;

  const allow = (permission: ReviewPermission) =>
    world.env.client.request('reviews.setPermission', { sessionId: world.session.id, permission });
  /** Resolves when nothing that sessionhub does on its own runs. */
  const settle = async () => {
    await world.env.daemon.roundSender.run(world.session.id);
    await world.env.daemon.reviewApprover.run(world.session.id);
  };
  const submitted = () => world.env.host.submitted;
  /** The review comments of the session with the state and the text of each. */
  const comments = async () => (await view()).comments.map(({ state, body }) => ({ state, body }));
  const propose = (body = 'Why?', overall?: string) =>
    world.env.daemon.reviewSessions.storeProposals(
      world.session.id,
      [
        {
          sessionId: world.session.id,
          path: 'changed.txt',
          fromLine: null,
          toLine: 2,
          replyTo: null,
          body,
          origin: 'agent',
          state: 'proposed',
          outdated: false,
          writtenAt: record().head,
        },
      ],
      overall === undefined
        ? null
        : {
            body: overall,
            event: 'request_changes',
            at: Date.now(),
            head: record().head,
            base: record().base,
          },
    );
  /** Makes the review one that nobody reviewed yet, as after a start with autoreview. */
  const start = async () => {
    const { store } = world.env.daemon;
    store.updateReview(world.session.id, {
      reviewedHead: null,
      reviewedBase: null,
      coveredReview: null,
      following: { ...NOT_FOLLOWED, permission: 'autoreview' },
    });
    await poll([], { reviews: { nodes: sentReviews() } });
  };
  /** The reviews on the host without the first one of `ownReviews`, with their comments. */
  const sentReviews = () =>
    ownReviews()
      .slice(1)
      .map((review, index) => {
        const { body, threads, replies } = submitted()[index]!;
        return { ...review, body, comments: { totalCount: threads.length + replies.length } };
      });
  const pollSent = (threads: Parameters<typeof poll>[0] = [], patch = {}) =>
    poll(threads, { reviews: { nodes: sentReviews() }, ...patch });
  const wait = { outcome: 'wait' as const, reason: 'The author must answer.' };
  const approve = { outcome: 'approve' as const, reason: 'Nothing is wrong.' };

  describe('of a new pull request', () => {
    beforeEach(start);

    it('asks the agent to review all of it', () => {
      expect(sends().at(-1)).toContain('You run this review for the owner:');
      expect(sends().at(-1)).toContain('Go through all of its changes');
    });

    it('sends what the agent proposed as one review with labels, after the assessment', async () => {
      await propose('Why?', 'Please add a test.');
      await settle();
      expect(submitted()).toEqual([]);
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([
        {
          slug: 'acme/widgets',
          number: 1,
          commit: world.env.repo.head,
          event: 'comment',
          body: `${LABEL}Please add a test.`,
          threads: [{ path: 'changed.txt', line: 2, startLine: null, body: `${LABEL}Why?` }],
          replies: [],
        },
      ]);
      expect((await view()).proposedReview).toBeNull();
      expect(await comments()).toEqual([{ state: 'submitted', body: 'Why?' }]);
      await pollSent();
      await settle();
      expect(submitted()).toHaveLength(1);
    });

    it('sends the overall comment alone', async () => {
      await world.env.daemon.reviewSessions.storeProposals(world.session.id, [], {
        body: 'Please add a test.',
        event: 'comment',
        at: Date.now(),
        head: record().head,
        base: record().base,
      });
      await assess(wait);
      await settle();
      expect(submitted()).toMatchObject([{ body: `${LABEL}Please add a test.`, threads: [] }]);
    });

    it('sends nothing when the agent proposed nothing', async () => {
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
    });

    it('approves with a label when the agent finds nothing', async () => {
      await assess(approve);
      await settle();
      expect(submitted()).toMatchObject([
        { event: 'approve', body: `${LABEL}Approved. I found nothing that must change.` },
      ]);
      const before = sends().length;
      await pollSent();
      expect((await view()).approval!.waitsOn).toBe('approved');
      expect(sends()).toHaveLength(before);
    });

    it('refuses an approval of what the agent wants to change, and a new review of the owner', async () => {
      await propose();
      await expect(assess(approve)).rejects.toMatchObject({ code: 'invalid' });
      await expect(assess({ outcome: 'review_again', reason: 'Look.' })).rejects.toMatchObject({
        code: 'invalid',
      });
      await assess(wait);
    });

    it('does not count as a review of the owner', async () => {
      await propose('Why?', 'Please add a test.');
      await assess(wait);
      await settle();
      const before = sends().length;
      const { reviewedHead, changedSinceReview, unreadComments } = await pollSent();
      expect(reviewedHead).toBeNull();
      expect(changedSinceReview).toBeNull();
      expect(unreadComments).toEqual([]);
      expect(sends()).toHaveLength(before);
    });

    it('says how many comments a review without an overall comment has', async () => {
      await propose();
      await assess(wait);
      await settle();
      expect(submitted()).toMatchObject([{ body: `${LABEL}I left 1 comment on the changes.` }]);
      expect((await view()).concerns).toEqual([]);
    });

    it('keeps its overall comment as a concern, and approves only after it is settled', async () => {
      const before = sends().length;
      await propose('Why?', 'Please add a test.');
      await assess(wait);
      await settle();
      await pollSent();
      const [concern, ...others] = (await view()).concerns!;
      expect(others).toEqual([]);
      expect((await view()).points).toMatchObject([
        { id: concern!.id, commentId: 'PRR_1', text: 'Please add a test.', by: 'agent' },
      ]);
      expect(sends()).toHaveLength(before);
      await expect(assess(approve)).rejects.toThrow(concern!.id);
      await assess({ ...approve, concerns: [world.decide(concern!.id)] });
      await settle();
      expect(submitted().at(-1)).toMatchObject({ event: 'approve' });
    });

    it('goes on after a push, and names the open comment', async () => {
      await propose();
      await assess(wait);
      await settle();
      const why = [thread('T_1', [comment('C_1', 'owner', `${LABEL}Why?`)])];
      await pollSent(why);
      world.setFollowing({ headAt: 0 });
      const head = push({ 'added.txt': 'new\nmore\n' });
      await pollSent(why, { headRefOid: head });
      world.setFollowing({ headAt: 0 });
      await pollSent(why, { headRefOid: head });
      expect(sends().at(-1)).toContain('T_1 · changed.txt:2');
      expect(sends().at(-1)).not.toContain('Go through all of its changes');
    });

    it('approves when every discussion is settled', async () => {
      await propose();
      await assess(wait);
      await settle();
      const why = (resolvedBy: string | null = null) =>
        thread(
          'T_1',
          [comment('C_1', 'owner', `${LABEL}Why?`), comment('C_2', 'mona', 'Fixed.')],
          resolvedBy,
        );
      const threads = [why()];
      const { host } = world.env;
      const resolve = host.setResolved.bind(host);
      host.setResolved = async (...params) => {
        threads[0] = why('owner');
        await resolve(...params);
      };
      await pollSent(threads);
      await assess({ ...approve, concerns: [world.decide('T_1')] });
      await settle();
      expect(world.env.host.writes).toContain('resolve T_1');
      expect(submitted().at(-1)).toMatchObject({
        event: 'approve',
        body: `${LABEL}Approved. Every discussion is settled.`,
      });
    });

    it('drops the comments of an earlier commit, and gives them to the agent again', async () => {
      await propose('Name the limit.');
      const head = push({ 'added.txt': 'new\nmore\n' });
      answer([], { headRefOid: head, reviews: { nodes: [] } });
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
      expect(record().head).toBe(head);
      world.setFollowing({ headAt: 0 });
      await pollSent([], { headRefOid: head });
      expect(sends().at(-1)).toContain('changed.txt:2: Name the limit.');
      expect(await comments()).toEqual([]);
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
    });

    it('leaves a comment that the owner wrote to the owner', async () => {
      await world.env.client.request('reviews.addDraft', {
        sessionId: world.session.id,
        path: 'changed.txt',
        fromLine: null,
        toLine: 2,
        body: 'Mine.',
        origin: 'you',
        head: record().head,
      });
      await propose();
      await assess(wait);
      await settle();
      expect(submitted()[0]!.threads.map(({ body }) => body)).toEqual([`${LABEL}Why?`]);
      expect(await comments()).toContainEqual({ state: 'draft', body: 'Mine.' });
    });

    it('leaves a suggestion with a text of the owner to the owner', async () => {
      await propose();
      const [proposal] = (await view()).comments;
      await world.env.client.request('reviews.updateComment', {
        sessionId: world.session.id,
        id: proposal!.id,
        action: 'edit',
        body: 'Why not?',
        replaces: 'Why?',
        proposed: true,
      });
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Why not?' }]);
    });

    it('leaves a suggestion with lines of the owner to the owner', async () => {
      await propose();
      const [proposal] = (await view()).comments;
      await world.env.client.request('reviews.updateComment', {
        sessionId: world.session.id,
        id: proposal!.id,
        action: 'edit',
        toLine: 1,
        head: record().head,
        proposed: true,
      });
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Why?' }]);
    });

    it('leaves an overall comment that came after the assessment to the owner', async () => {
      const { store, reviewSessions } = world.env.daemon;
      await propose('Why?', 'Please add a test.');
      // Holds the review back until the agent proposed again.
      store.updateReview(world.session.id, { pendingReview: true });
      await assess(wait);
      const { head, base } = record();
      await reviewSessions.storeProposals(world.session.id, [], {
        body: 'Another thought.',
        event: 'comment',
        at: Date.now() + 1,
        head,
        base,
      });
      store.updateReview(world.session.id, { pendingReview: false });
      await settle();
      expect(submitted()).toMatchObject([{ threads: [{ body: `${LABEL}Why?` }] }]);
      expect(submitted()[0]!.body).not.toContain('Another thought.');
      expect((await view()).proposedReview).toMatchObject({ body: 'Another thought.' });
    });

    it('leaves the suggestions that the owner asked for to the owner, and waits for them', async () => {
      world.env.daemon.store.updateReview(world.session.id, {
        suggestions: { state: 'asked', at: Date.now(), found: 0 },
      });
      await propose();
      await assess(approve);
      await settle();
      expect(submitted()).toEqual([]);
      expect((await view()).approval).toMatchObject({ waitsOn: 'unfinished' });
    });

    it('comments on a draft, and does not approve it', async () => {
      const { reviewable } = world.env.host;
      reviewable.set('acme/widgets#1', { ...reviewable.get('acme/widgets#1')!, state: 'draft' });
      await poll([], { isDraft: true, reviews: { nodes: [] } });
      await propose();
      await assess(wait);
      await settle();
      expect(submitted()).toMatchObject([{ event: 'comment' }]);
      await pollSent([], { isDraft: true });
      await assess(approve);
      await settle();
      expect(submitted()).toHaveLength(1);
      expect((await view()).approval).toMatchObject({ waitsOn: 'draft' });
    });

    it('leaves a comment that the agent proposed outside a review to the owner', async () => {
      await assess(wait);
      await propose();
      await settle();
      expect(submitted()).toEqual([]);
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Why?' }]);
    });

    it('sends no comment after the owner took over, and leaves them as suggestions', async () => {
      await propose();
      await allow('ask');
      await assess(wait).catch(() => {});
      await settle();
      expect(submitted()).toEqual([]);
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Why?' }]);
    });

    it.each([
      ['its comments', wait],
      ['its approval', approve],
    ])('sends none of %s when the owner takes over during the last read', async (_, answered) => {
      if (answered === wait) await propose();
      const { host, client } = world.env;
      const read = host.pullRequestForReview.bind(host);
      let takeOver: Promise<unknown> | null = null;
      host.pullRequestForReview = async (...params) => {
        takeOver ??= allow('ask');
        // The daemon takes the requests of an app in order, so it has the first one after this.
        await client.request('config.get', {});
        return read(...params);
      };
      await assess(answered);
      await settle();
      expect(takeOver).not.toBeNull();
      await takeOver;
      await settle();
      expect(submitted()).toEqual([]);
      expect(record().following.permission).toBe('ask');
    });

    it.each([
      ['rejects', { action: 'reject' as const, replaces: 'Why?' }],
      [
        'edits',
        { action: 'edit' as const, body: 'Why not?', replaces: 'Why?', proposed: true as const },
      ],
    ])('leaves out a comment that the owner %s during the last read', async (_, change) => {
      await propose('Why?');
      await propose('Name the limit.');
      const [first] = (await view()).comments;
      const { host, client } = world.env;
      const read = host.pullRequestForReview.bind(host);
      let changed: Promise<unknown> | null = null;
      host.pullRequestForReview = async (...params) => {
        changed ??= client.request('reviews.updateComment', {
          sessionId: world.session.id,
          id: first!.id,
          ...change,
        });
        await client.request('config.get', {});
        return read(...params);
      };
      await assess(wait);
      await settle();
      expect(changed).not.toBeNull();
      await changed;
      expect(submitted()).toMatchObject([{ threads: [{ body: `${LABEL}Name the limit.` }] }]);
      expect(submitted()).toHaveLength(1);
    });

    it.each(['comment', 'overall'] as const)(
      'leaves out a text that the owner starts to discuss during the last read (%s)',
      async (kind) => {
        await propose('Why?', 'Please add a test.');
        await propose('Name the limit.');
        const [first] = (await view()).comments;
        const { daemon, host, client } = world.env;
        const read = host.pullRequestForReview.bind(host);
        let discussed: Promise<unknown> | null = null;
        host.pullRequestForReview = async (...params) => {
          if (discussed === null) {
            // The look at the terminals can take longer than the rest of the sending.
            vi.spyOn(daemon.sessions, 'refreshAgents').mockImplementationOnce(
              () => new Promise((resolve) => setTimeout(resolve, 300)),
            );
            discussed = client.request('threads.create', {
              sessionId: world.session.id,
              root: world.session.cwd,
              path: '',
              fromLine: null,
              toLine: null,
              body: 'Is this worth it?',
              about: kind === 'comment' ? { kind, id: first!.id } : { kind },
            });
            await client.request('config.get', {});
          }
          return read(...params);
        };
        await assess(wait);
        await settle();
        expect(discussed).not.toBeNull();
        await discussed;
        const [sent, ...others] = submitted();
        expect(others).toEqual([]);
        const texts = [sent!.body, ...sent!.threads.map(({ body }) => body)];
        expect(texts).toEqual(
          (kind === 'comment'
            ? ['Please add a test.', 'Name the limit.']
            : ['I left 2 comments on the changes.', 'Why?', 'Name the limit.']
          ).map((text) => `${LABEL}${text}`),
        );
      },
    );

    it('sends nothing when its comments change while the host prepares the review', async () => {
      await propose('Why?');
      await propose('Name the limit.');
      const { host } = world.env;
      const read = host.pullRequestForReview.bind(host);
      let changed = false;
      host.pullRequestForReview = async (...params) => {
        if (!changed) {
          changed = true;
          const [first] = world.env.daemon.store.reviewComments(world.session.id);
          world.env.daemon.store.deleteReviewComment(first!.id);
        }
        return read(...params);
      };
      await assess(wait);
      await settle();
      const texts = submitted().map(({ threads }) => threads.map(({ body }) => body));
      expect(changed).toBe(true);
      expect(texts.flat()).not.toContain(`${LABEL}Why?`);
      await settle();
      expect(submitted()).toMatchObject([{ threads: [{ body: `${LABEL}Name the limit.` }] }]);
    });

    it('leaves out a comment whose lines left the diff, and sends the others', async () => {
      await propose('Why?');
      await propose('Name the limit.');
      const { store } = world.env.daemon;
      const [first] = store.reviewComments(world.session.id);
      store.updateReviewComment(first!.id, { outdated: true });
      await assess(wait);
      await settle();
      expect(submitted()).toMatchObject([{ threads: [{ body: `${LABEL}Name the limit.` }] }]);
    });

    it('owes the agent no message after a review of the owner when its comments went out', async () => {
      await propose();
      await assess(wait);
      await settle();
      await assess(wait);
      const { following } = record();
      expect(afterReview(following, { reviewedCode: '', reviewedBaseRef: null }).owedSince).toBe(
        null,
      );
    });

    it('goes on to follow the pull request after the owner took over', async () => {
      await propose();
      await assess(wait);
      await settle();
      await allow('ask');
      const before = sends().length;
      await pollSent([
        thread('T_1', [comment('C_1', 'owner', `${LABEL}Why?`), comment('C_2', 'mona')]),
      ]);
      expect(sends()).toHaveLength(before + 1);
      expect(sends().at(-1)).not.toContain('You run this review');
    });

    it('tries a refused review three times', async () => {
      world.env.host.submitFail = new Error('422 no');
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      await propose();
      await assess(wait);
      const send = vi.spyOn(world.env.host, 'submitReview');
      for (let round = 0; round < 5; round += 1) await settle();
      expect(record().following.roundRefused).toMatchObject({ tries: 3, error: '422 no' });
      expect(send.mock.calls.length).toBeLessThanOrEqual(3);
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Why?' }]);
    });

    it('finds a review whose answer got lost, and sends no second one', async () => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      host.submitReview = async (input) => {
        await send(input);
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      await propose('Why?', 'Please add a test.');
      await assess(wait);
      await settle();
      expect(record().following.rounds).toMatchObject([{ reviewId: null }]);
      await pollSent();
      await settle();
      expect(record().following.rounds).toMatchObject([{ reviewId: 'PRR_1' }]);
      expect(await comments()).toEqual([{ state: 'submitted', body: 'Why?' }]);
      expect((await view()).proposedReview).toBeNull();
      expect((await view()).points).toMatchObject([{ text: 'Please add a test.' }]);
      expect(submitted()).toHaveLength(1);
    });

    it.each([
      [
        'an edit of the owner',
        (id: number) =>
          world.env.client.request('reviews.updateComment', {
            sessionId: world.session.id,
            id,
            action: 'edit',
            body: 'Why not?',
            replaces: 'Why?',
            proposed: true,
          }),
      ],
      [
        'a discussion with the owner',
        async (id: number) => {
          const sessionId = world.session.id;
          const { id: threadId } = await world.env.client.request('threads.create', {
            sessionId,
            root: world.session.cwd,
            path: '',
            fromLine: null,
            toLine: null,
            body: 'Is this worth it?',
            about: { kind: 'comment', id },
          });
          await world.env.daemon.reviewSessions.updateDiscussed(
            sessionId,
            threadId,
            textId('Why?'),
            'Why not?',
          );
        },
      ],
    ])('keeps the text from %s after a comment went out with a lost answer', async (_, change) => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      host.submitReview = async (input) => {
        await send(input);
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      await propose('Why?');
      await propose('Name the limit.');
      await assess(wait);
      await settle();
      const [first] = (await view()).comments;
      await change(first!.id);
      await pollSent();
      await settle();
      expect(record().following.rounds).toMatchObject([{ reviewId: 'PRR_1' }]);
      expect(await comments()).toEqual([
        { state: 'proposed', body: 'Why not?' },
        { state: 'submitted', body: 'Name the limit.' },
      ]);
      expect(submitted()).toHaveLength(1);
    });

    it('takes no approval while the host did not tell if the comments went out', async () => {
      const { host } = world.env;
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      host.submitReview = async ({ beforeWrite }) => {
        await beforeWrite?.();
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      await propose('Why?');
      await assess(wait);
      await settle();
      expect(record().following.rounds).toMatchObject([{ reviewId: null }]);
      await expect(assess(approve)).rejects.toThrow('is not known yet');
    });

    describe('with a lost answer, after which the owner took over', () => {
      beforeEach(async () => {
        const { host } = world.env;
        const send = host.submitReview.bind(host);
        vi.spyOn(process.stderr, 'write').mockReturnValue(true);
        host.submitReview = async (input) => {
          await send(input);
          host.submitReview = send;
          throw new Error(MAY_HAVE_PUBLISHED_TEXT);
        };
        await propose('Why?', 'Please add a test.');
        await assess(wait);
        await settle();
        await allow('ask');
      });

      const accept = async () => {
        const [first] = (await view()).comments;
        const { sessionId } = record();
        await world.env.client.request('reviews.updateComment', {
          sessionId,
          id: first!.id,
          action: 'accept',
          replaces: 'Why?',
        });
        await world.env.client.request('reviews.useProposedOverall', {
          sessionId,
          proposal: record().proposedReview!.at,
          replaces: '',
        });
        return first!.id;
      };
      const submit = () =>
        world.env.client.request('reviews.submit', {
          sessionId: world.session.id,
          event: 'comment',
          body: 'Please add a test.',
          head: record().head,
          overall: 'Please add a test.',
        });

      it('marks what the owner accepted as sent', async () => {
        await accept();
        await pollSent();
        expect(await comments()).toEqual([{ state: 'submitted', body: 'Why?' }]);
        expect(record()).toMatchObject({ overall: null, proposedReview: null });
      });

      it('keeps what the owner accepted and then changed', async () => {
        const id = await accept();
        const { sessionId } = record();
        await world.env.client.request('reviews.updateComment', {
          sessionId,
          id,
          action: 'edit',
          body: 'Why not?',
          replaces: 'Why?',
        });
        await world.env.client.request('reviews.setOverall', {
          sessionId,
          body: 'Please add two tests.',
          head: record().head,
          replaces: 'Please add a test.',
        });
        await pollSent();
        expect(await comments()).toEqual([{ state: 'draft', body: 'Why not?' }]);
        expect(record().overall).toMatchObject({ body: 'Please add two tests.' });
      });

      it('sends nothing a second time with the review of the owner', async () => {
        await accept();
        answer([], { reviews: { nodes: sentReviews() } });
        await expect(submit()).rejects.toThrow('the overall comment changed');
        expect(submitted()).toHaveLength(1);
        expect(await comments()).toEqual([{ state: 'submitted', body: 'Why?' }]);
      });

      it('refuses the review of the owner while the host does not tell what it has', async () => {
        await accept();
        vi.spyOn(world.env.daemon.reviewPoller, 'refresh').mockResolvedValue(null);
        await expect(submit()).rejects.toThrow('is not known yet');
        expect(submitted()).toHaveLength(1);
      });

      it('sends what the owner accepted when the host never got it', async () => {
        await accept();
        world.env.host.submitted.length = 0;
        answer([], { reviews: { nodes: [] } });
        await submit();
        expect(submitted()).toMatchObject([
          { body: 'Please add a test.', threads: [{ body: 'Why?' }] },
        ]);
      });
    });

    it('takes no review of the owner for one that the host never got', async () => {
      const { host } = world.env;
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const at = new Date().toISOString();
      const ofOwner = world.ownReview('R_9', 'COMMENTED', record().head, at);
      const reviews = { nodes: [{ ...ofOwner, comments: { totalCount: 1 } }] };
      const threads = [
        {
          ...thread('T_9', [comment('C_9', 'owner')]),
          reviewOf: { nodes: [{ pullRequestReview: { id: 'R_9' } }] },
        },
      ];
      vi.spyOn(host, 'submitReview').mockImplementation(async ({ beforeWrite }) => {
        await beforeWrite?.();
        answer(threads, { reviews });
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      });
      await propose();
      await assess(wait);
      await settle();
      await poll(threads, { reviews });
      expect(record().following.rounds).toEqual([]);
      expect(record().reviewedHead).toBe(record().head);
    });

    it('sends the review again when the host never got it', async () => {
      const { host } = world.env;
      const send = host.submitReview.bind(host);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      host.submitReview = async ({ beforeWrite }) => {
        await beforeWrite?.();
        host.submitReview = send;
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      };
      await propose();
      await assess(wait);
      await settle();
      expect(submitted()).toEqual([]);
      await pollSent();
      await settle();
      expect(submitted()).toHaveLength(1);
      expect(record().following.rounds).toMatchObject([{ reviewId: 'PRR_1' }]);
    });
  });

  describe('that the owner hands over during a review', () => {
    beforeEach(async () => {
      await poll([]);
      await assess(wait);
    });

    it('tells the agent at once, and gives it the suggestions that wait', async () => {
      await propose('Name the limit.');
      await allow('autoreview');
      // No read of the host comes first.
      await vi.waitFor(() =>
        expect(sends().at(-1)).toContain('You run this review for the owner:'),
      );
      expect(sends().at(-1)).toContain('changed.txt:2: Name the limit.');
      expect(await comments()).toEqual([]);
    });

    it('sends no suggestion that the agent did not propose again', async () => {
      await propose();
      await allow('autoreview');
      await settle();
      expect(submitted()).toEqual([]);
    });

    it('takes no answer to a message from before', async () => {
      const { message } = record().following;
      await allow('autoreview');
      await expect(assess({ ...wait, message })).rejects.toMatchObject({ code: 'outdated' });
    });

    it('leaves a suggestion that the owner discusses to the owner', async () => {
      await propose('Name the limit.');
      const [proposal] = (await view()).comments;
      vi.spyOn(world.env.daemon.store, 'discussionAbout').mockImplementation(
        (_, about) =>
          (about.kind === 'comment' && about.id === proposal!.id ? { id: 1 } : null) as never,
      );
      await allow('autoreview');
      await poll([]);
      expect(sends().at(-1)).not.toContain('Name the limit.');
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Name the limit.' }]);
    });
  });

  describe('that the owner hands over with suggestions', () => {
    /** Runs `change` after the message to the agent is ready and before the agent gets it. */
    const beforeDelivery = (change: () => unknown) => {
      const { sessions } = world.env.daemon;
      const deliver = sessions.deliverToAgent.bind(sessions);
      vi.spyOn(sessions, 'deliverToAgent').mockImplementationOnce(async (...params) => {
        await change();
        return deliver(...params);
      });
    };

    beforeEach(async () => {
      await poll([]);
      await assess(wait);
      await propose('Name the limit.', 'Please add a test.');
    });

    it('keeps a suggestion that the owner changes while the message is on its way', async () => {
      const [proposal] = (await view()).comments;
      beforeDelivery(() =>
        world.env.client.request('reviews.updateComment', {
          sessionId: world.session.id,
          id: proposal!.id,
          action: 'edit',
          body: 'Name both limits.',
          replaces: 'Name the limit.',
          proposed: true,
        }),
      );
      await allow('autoreview');
      await poll([]);
      expect(sends().at(-1)).toContain('You run this review for the owner:');
      expect(await comments()).toEqual([{ state: 'proposed', body: 'Name both limits.' }]);
      expect((await view()).proposedReview).toBeNull();
    });

    it('keeps an overall comment that the owner starts to discuss meanwhile', async () => {
      const { store } = world.env.daemon;
      beforeDelivery(() =>
        vi
          .spyOn(store, 'discussionAbout')
          .mockImplementation((_, about) => (about.kind === 'overall' ? { id: 1 } : null) as never),
      );
      await allow('autoreview');
      await poll([]);
      expect(sends().at(-1)).toContain('You run this review for the owner:');
      expect(await comments()).toEqual([]);
      expect(record().proposedReview).toMatchObject({ body: 'Please add a test.' });
    });
  });

  it.each([
    [false, 'autoreview'],
    [true, null],
  ])('starts with a review, but not of an own pull request (%s)', async (isOwn, permission) => {
    const env = await reviewDaemon();
    try {
      const { reviewable } = env.host;
      const known = reviewable.get('acme/widgets#1')!;
      reviewable.set('acme/widgets#1', { ...known, viewerIsAuthor: isOwn });
      const { id } = await env.client.request('reviews.start', {
        repo: env.repo.dir,
        number: 1,
        autoreview: true,
      });
      expect(env.daemon.store.review(id)!.following.permission).toBe(permission);
    } finally {
      await env.close();
    }
  });

  it('is refused on the own pull request of the owner', async () => {
    world.env.daemon.store.updateReview(world.session.id, { isOwn: true });
    await expect(allow('autoreview')).rejects.toMatchObject({ code: 'invalid' });
  });
});
