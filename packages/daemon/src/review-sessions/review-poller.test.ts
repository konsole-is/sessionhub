import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { prNode } from '../../test/github-answers.ts';
import { reviewDaemon, waitFor } from '../../test/review-daemon.ts';
import { fetchCommits, mergedBlob } from '../git/git.ts';
import { RateLimitError } from '../hosts/code-host.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import type { ReviewCommentRecord } from '../store/store.ts';
import { proposeComments } from './proposals.ts';

vi.mock(import('../git/git.ts'), async (importOriginal) => {
  const git = await importOriginal();
  return { ...git, mergedBlob: vi.fn(git.mergedBlob), fetchCommits: vi.fn(git.fetchCommits) };
});

const NEW_HEAD_TEXT = 'New commits arrived';

describe('the review poller', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
    vi.spyOn(env.daemon.sessions, 'deliverToAgent');
  });

  afterEach(() => env.close());

  /** Pushes a commit with the files `files` to the pull request, and returns it. */
  const push = (files: Record<string, string>) => {
    const { fork, git } = env.repo;
    for (const [path, text] of Object.entries(files)) writeFileSync(join(fork, path), text);
    git(fork, 'add', '.');
    git(fork, 'commit', '-q', '-m', 'push');
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    return git(fork, 'rev-parse', 'HEAD');
  };
  /** Makes GitHub answer with the pull request at the head `head`, with `patch` on its node. */
  const answer = (head: string, patch: Record<string, unknown> = {}) => {
    const node = {
      ...prNode(),
      title: 'Faster export',
      headRefOid: head,
      baseRefOid: env.repo.baseTip,
      reviewThreads: { nodes: [] },
      ...patch,
    } as PullRequestNode;
    env.host.answer = () => toSnapshot(node, Date.now(), { owner: 'acme', repo: 'widgets' });
    const { headRefOid, baseRefName, baseRefOid } = node;
    Object.assign(env.host.reviewable.get('acme/widgets#1')!, {
      headRefOid,
      baseRefName,
      baseRefOid,
    });
  };
  /** Reviews of the owner, oldest first. GitHub gives also each earlier one with every read. */
  const ownReviews = (...reviews: Array<{ oid: string; id?: string; state?: string }>) => ({
    reviews: {
      nodes: reviews.map(({ oid, id = 'R_1', state = 'APPROVED' }, index) => {
        const at = `2026-12-17T10:0${index}:00Z`;
        return {
          id,
          state,
          body: '',
          submittedAt: state === 'PENDING' ? null : at,
          createdAt: at,
          commit: { oid },
          viewerDidAuthor: true,
          author: { login: 'owner', __typename: 'User' },
        };
      }),
    },
  });
  /** A review of the owner at the commit `oid`. */
  const ownReview = (oid: string, state = 'APPROVED', id = 'R_1') => ownReviews({ oid, state, id });
  const get = () => env.client.request('reviews.get', { sessionId: session.id });

  /** The texts that the daemon typed into the agent of the review session. */
  const sends = () =>
    vi
      .mocked(env.daemon.sessions.deliverToAgent)
      .mock.calls.filter(([id]) => id === session.id)
      .map(([, text]) => String(text));
  const draft = (patch: Partial<ReviewCommentRecord> = {}) =>
    env.daemon.store.insertReviewComment(session.id, {
      sessionId: session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      replyTo: null,
      body: 'Keep it lower case.',
      origin: 'you',
      state: 'draft',
      outdated: false,
      writtenAt: env.repo.head,
      ...patch,
    });
  const comments = () => env.daemon.store.reviewComments(session.id);

  it('pins a new head, clears the marks of the changed files only, and tells the session once', async () => {
    for (const path of ['changed.txt', 'added.txt'])
      env.daemon.store.setReviewed(session.id, session.cwd, path, true);
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.head).toBe(head);
    expect(view.base).toBe(env.repo.mergeBase);
    expect([...env.daemon.store.reviewedOf(session.id, session.cwd)]).toEqual(['changed.txt']);
    expect(
      env.repo.git(
        env.repo.dir,
        'rev-parse',
        `refs/sessionhub/reviews/${session.id}/seen/${env.repo.head}`,
      ),
    ).toBe(env.repo.head);
    expect(
      env.repo.git(env.repo.dir, 'rev-parse', `refs/sessionhub/reviews/${session.id}/head`),
    ).toBe(head);
    await env.daemon.reviewPoller.poll();
    const sent = sends().filter((text) => text.includes(NEW_HEAD_TEXT));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(`git checkout --detach ${head}`);
  });

  describe('a new base branch', () => {
    const baseRef = () =>
      env.repo.git(env.repo.dir, 'rev-parse', `refs/sessionhub/reviews/${session.id}/base`);
    /**
     * Pushes a pull request of two commits: the first changes line 3 of changed.txt, the
     * second adds the file fresh.txt. Pins it, and pushes the first commit as the branch
     * develop. Returns both commits.
     */
    const twoCommits = async () => {
      const { fork, git } = env.repo;
      writeFileSync(join(fork, 'changed.txt'), 'one\nTWO\nTHREE\n');
      git(fork, 'commit', '-q', '-am', 'first');
      const first = git(fork, 'rev-parse', 'HEAD');
      git(fork, 'push', '-q', 'origin', 'HEAD:refs/heads/develop');
      const head = push({ 'fresh.txt': 'fresh\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      return { first, head };
    };

    it('pins the new merge base of the same head, outdates the drafts that left the diff, and sends no message', async () => {
      const { first, head } = await twoCommits();
      const sent = sends().length;
      const left = draft({ path: 'changed.txt', toLine: 3, writtenAt: head });
      const kept = draft({ path: 'fresh.txt', toLine: 1, writtenAt: head });
      for (const path of ['changed.txt', 'fresh.txt'])
        env.daemon.store.setReviewed(session.id, session.cwd, path, true);
      answer(head, { baseRefName: 'develop', baseRefOid: first });
      await env.daemon.reviewPoller.poll();
      const view = await get();
      expect(view).toMatchObject({ head, base: first });
      expect(env.daemon.store.review(session.id)?.baseRefName).toBe('develop');
      expect(baseRef()).toBe(first);
      expect(view.workspace.diff.map((file) => file.path)).toEqual(['fresh.txt']);
      const byId = new Map(comments().map((each) => [each.id, each]));
      expect(byId.get(left.id)).toMatchObject({ outdated: true, toLine: 3 });
      expect(byId.get(kept.id)).toMatchObject({ outdated: false, toLine: 1 });
      expect([...env.daemon.store.reviewedOf(session.id, session.cwd)]).toEqual(['fresh.txt']);
      expect(sends()).toHaveLength(sent);
    });

    it('lists what a new base branch brought into the pull request after the review, without a push', async () => {
      const { first, head } = await twoCommits();
      const develop = { baseRefName: 'develop', baseRefOid: first };
      answer(head, develop);
      await env.daemon.reviewPoller.poll();
      answer(head, { ...develop, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      expect((await get()).changedSinceReview).toEqual([]);
      answer(head, ownReview(head));
      await env.daemon.reviewPoller.poll();
      const view = await get();
      expect(view.base).toBe(env.repo.mergeBase);
      expect([...(view.changedSinceReview ?? [])].sort()).toEqual([
        'added.txt',
        'changed.txt',
        'gone.txt',
        'image.bin',
        'new-name.txt',
        'old-name.txt',
      ]);
      answer(head, ownReviews({ oid: head }, { oid: head, id: 'R_2' }));
      await env.daemon.reviewPoller.poll();
      expect((await get()).changedSinceReview).toEqual([]);
    });

    it('counts every file as changed after a review that arrives with the new base branch', async () => {
      const { first, head } = await twoCommits();
      answer(head, { baseRefName: 'develop', baseRefOid: first, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      expect((await get()).changedSinceReview).toEqual(['fresh.txt']);
      answer(head, ownReview(head));
      await env.daemon.reviewPoller.poll();
      expect((await get()).changedSinceReview).toContain('added.txt');
    });

    it('counts every file as changed after a review that arrives as the base branch takes a commit of the pull request', async () => {
      const { first, head } = await twoCommits();
      answer(head, { baseRefOid: first, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      expect(await get()).toMatchObject({ base: first, changedSinceReview: ['fresh.txt'] });
      answer(head, {
        baseRefOid: first,
        ...ownReviews({ oid: head }, { oid: head, id: 'R_2' }),
      });
      await env.daemon.reviewPoller.poll();
      expect((await get()).changedSinceReview).toEqual([]);
    });

    it('takes a second review of the same head as a review of the code that a new base left', async () => {
      const { first, head } = await twoCommits();
      const develop = { baseRefName: 'develop', baseRefOid: first };
      const following = () => env.daemon.store.review(session.id)!.following;
      answer(head, ownReview(head));
      await env.daemon.reviewPoller.poll();
      answer(head, { ...develop, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      expect(following().reviewedCode).not.toBe(following().code);
      answer(head, { ...develop, ...ownReviews({ oid: head }, { oid: head, id: 'R_2' }) });
      await env.daemon.reviewPoller.poll();
      expect(following().reviewedCode).toBe(following().code);
    });

    it('keeps the pins while a review waits for a base that only a later fetch gets', async () => {
      const { first, head } = await twoCommits();
      const { fork, git, mergeBase } = env.repo;
      const tip = git(fork, 'commit-tree', `${first}^{tree}`, '-p', first, '-m', 'on the base');
      const fetch = vi.mocked(fetchCommits).getMockImplementation()!;
      vi.mocked(fetchCommits).mockImplementationOnce(async (...args) => {
        const fetched = await fetch(...args);
        git(fork, 'push', '-q', 'origin', `${tip}:refs/heads/late`);
        return fetched;
      });
      answer(head, { baseRefOid: tip, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      expect(await get()).toMatchObject({ base: mergeBase, reviewedHead: null });
      await env.daemon.reviewPoller.poll();
      expect(await get()).toMatchObject({
        base: first,
        reviewedHead: head,
        changedSinceReview: ['fresh.txt'],
      });
    });

    it('takes the base of a review from a read that began before an earlier one pinned the new base branch', async () => {
      const { first, head } = await twoCommits();
      const develop = { baseRefName: 'develop', baseRefOid: first };
      const gates: Array<() => void> = [];
      const read = env.host.fetchItems.bind(env.host);
      env.host.fetchItems = async (refs) => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return read(refs);
      };
      const earlier = env.daemon.reviewPoller.poll();
      const later = env.daemon.reviewPoller.read(session.id);
      await waitFor(() => gates.length === 2);
      answer(head, develop);
      gates[0]!();
      await earlier;
      answer(head, { ...develop, ...ownReview(head) });
      gates[1]!();
      await later;
      expect(await get()).toMatchObject({
        base: first,
        reviewedHead: head,
        changedSinceReview: [],
      });
    });

    it('counts every file as changed after a review of an unread commit when the base branch took an earlier one', async () => {
      const { head: earlier } = await twoCommits();
      const { fork, git } = env.repo;
      git(fork, 'rm', '-q', 'fresh.txt');
      const head = push({ 'more.txt': 'more\n' });
      answer(head, { baseRefOid: earlier, ...ownReview(head) });
      await env.daemon.reviewPoller.poll();
      const view = await get();
      expect(view).toMatchObject({ base: earlier, reviewedHead: head });
      expect([...view.changedSinceReview!].sort()).toEqual(['fresh.txt', 'more.txt']);
    });

    it('gives the agent the reviewed head, merge base and branch when asking for proposals', async () => {
      const { head, base } = await get();
      answer(head, { baseRefName: 'develop', ...ownReviews() });
      await env.daemon.reviewPoller.poll();
      await env.client.request('reviews.propose', { sessionId: session.id });
      const message = sends().find((text) => text.includes('propose_review_comments'));
      expect(message).toContain(`head ${head}`);
      expect(message).toContain(`base ${base}`);
      expect(message).toContain('base_branch develop');
    });

    it('refuses a late verdict for the old branch when both commits stay the same', async () => {
      const { head, base, pullRequest } = await get();
      const sessionId = session.id;
      const propose = (base_branch: string, body: string) =>
        env.daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'propose_review_comments', {
          head,
          base,
          base_branch,
          review: { body, verdict: 'approve' },
        });
      answer(head, { baseRefName: 'develop', ...ownReviews() });
      await env.daemon.reviewPoller.poll();
      await propose('develop', 'Ready for develop.');
      await expect(propose(pullRequest.baseRefName, 'Ready for main.')).rejects.toMatchObject({
        code: 'outdated',
      });
      expect((await get()).proposedReview).toMatchObject({
        body: 'Ready for develop.',
        head,
        base,
        baseRefName: 'develop',
      });
    });

    it('refuses a verdict if the target changes while the proposal waits to be saved', async () => {
      const { head, base, pullRequest } = await get();
      const { reviewSessions, reviewPoller, mcp } = env.daemon;
      const save = reviewSessions.storeProposals.bind(reviewSessions);
      vi.spyOn(reviewSessions, 'storeProposals').mockImplementationOnce(async (...args) => {
        answer(head, { baseRefName: 'develop', ...ownReviews() });
        await reviewPoller.poll();
        return save(...args);
      });
      await expect(
        mcp.call({ sessionEnv: session.id, parentPid: 0 }, 'propose_review_comments', {
          head,
          base,
          base_branch: pullRequest.baseRefName,
          review: { body: 'Ready for main.', verdict: 'approve' },
        }),
      ).rejects.toMatchObject({ code: 'outdated' });
      expect(env.daemon.store.review(session.id)!.proposedReview).toBeNull();
    });

    it.each(['current', 'legacy'])(
      'keeps the draft but drops verdicts from the previous target when both commits stay the same (%s)',
      async (version) => {
        const { head, base, pullRequest } = await get();
        const sessionId = session.id;
        const propose = (body: string, base_branch = pullRequest.baseRefName) =>
          env.daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'propose_review_comments', {
            head,
            base,
            base_branch,
            comments: [],
            review: { body, verdict: 'request_changes' },
          });
        await propose('Check the export.');
        await env.client.request('reviews.useProposedOverall', {
          sessionId,
          proposal: (await get()).proposedReview!.at,
        });
        await propose('Check the import too.');
        if (version === 'legacy') {
          const { overall, proposedReview } = env.daemon.store.review(sessionId)!;
          if (overall) delete overall.baseRefName;
          if (proposedReview) delete proposedReview.baseRefName;
          env.daemon.store.updateReview(sessionId, { overall, proposedReview });
        }
        const { proposedReview: earlier, overall } = await get();
        expect(earlier?.event).toBe('request_changes');
        expect(overall?.event).toBe('request_changes');
        answer(head, { baseRefName: 'develop', ...ownReviews() });
        await env.daemon.reviewPoller.poll();
        expect(await get()).toMatchObject({
          head,
          base,
          pullRequest: { baseRefName: 'develop' },
          proposedReview: null,
          overall: { body: 'Check the export.', event: null },
        });
        await expect(
          env.client.request('reviews.useProposedOverall', {
            sessionId,
            proposal: earlier!.at,
          }),
        ).rejects.toMatchObject({ code: 'outdated' });
        await env.client.request('reviews.setOverall', {
          sessionId,
          head,
          base,
          body: 'Check the export again.',
          replaces: 'Check the export.',
        });
        expect((await get()).overall).toMatchObject({
          body: 'Check the export again.',
          event: null,
        });
        await propose('Review the new branch.', 'develop');
        expect((await get()).proposedReview).toMatchObject({
          body: 'Review the new branch.',
          event: 'request_changes',
        });
      },
    );

    it('rejects approval of the previous target even when both commits stay the same', async () => {
      const { head, base, pullRequest } = await get();
      const approve = (baseRefName?: string) =>
        env.client.request('reviews.submit', {
          sessionId: session.id,
          event: 'approve',
          body: '',
          head,
          base,
          baseRefName,
        });
      answer(head, { baseRefName: 'develop', ...ownReviews() });
      await env.daemon.reviewPoller.poll();
      const current = await get();
      expect(current).toMatchObject({ head, base, pullRequest: { baseRefName: 'develop' } });
      await expect(approve(pullRequest.baseRefName)).rejects.toMatchObject({ code: 'outdated' });
      await expect(approve()).rejects.toMatchObject({ code: 'outdated' });
      expect(env.host.submitted).toEqual([]);
      const record = () => env.daemon.store.review(session.id)!.following.approvedDiff;
      expect(record()).toBeUndefined();
      const { reviewId } = await approve(current.pullRequest.baseRefName);
      expect(env.host.submitted).toHaveLength(1);
      expect(record()).toEqual({ reviewId, head, base, baseRefName: 'develop' });
    });

    it.each(['approve', 'comment'] as const)(
      'requires the reviewed base for %s after the merge base moves on the same branch',
      async (event) => {
        const { first, head } = await twoCommits();
        const { base, pullRequest } = await get();
        const baseRefName = pullRequest.baseRefName;
        answer(head, { baseRefOid: first, ...ownReviews() });
        await env.daemon.reviewPoller.poll();
        expect(await get()).toMatchObject({ head, base: first, pullRequest: { baseRefName } });
        if (event === 'comment') draft({ path: 'fresh.txt', toLine: 1, writtenAt: head });
        const send = (base?: string) =>
          env.client.request('reviews.submit', {
            sessionId: session.id,
            event,
            body: '',
            head,
            baseRefName,
            base,
          });
        await expect(send()).rejects.toMatchObject({ code: 'outdated' });
        await expect(send(base)).rejects.toMatchObject({ code: 'outdated' });
        expect(env.host.submitted).toEqual([]);
        await send(first);
        expect(env.host.submitted).toHaveLength(1);
        expect(env.host.submitted[0]!.threads).toHaveLength(event === 'comment' ? 1 : 0);
      },
    );

    it('checks the target branch for new inline drafts but lets replies through', async () => {
      const { head, base, pullRequest } = await get();
      const send = () =>
        env.client.request('reviews.submit', {
          sessionId: session.id,
          event: 'comment',
          body: '',
          head,
          base,
          baseRefName: pullRequest.baseRefName,
        });
      answer(head, { baseRefName: 'develop', ...ownReviews() });
      await env.daemon.reviewPoller.poll();
      draft({ replyTo: 'PRRT_1', toLine: null });
      await expect(send()).resolves.toMatchObject({ submitted: 1 });
      draft();
      await expect(send()).rejects.toMatchObject({ code: 'outdated' });
      expect(env.host.submitted).toHaveLength(1);
      expect(comments().filter((comment) => comment.state === 'draft')).toHaveLength(1);
    });

    it('keeps the base of a review that sessionhub sent when the base changes before the next read', async () => {
      const { first, head } = await twoCommits();
      const develop = { baseRefName: 'develop', baseRefOid: first };
      answer(head, develop);
      await env.daemon.reviewPoller.poll();
      const { base } = await get();
      const { reviewId } = await env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'approve',
        body: '',
        head,
        base,
        baseRefName: 'develop',
        overall: null,
        proposal: null,
        comments: [],
      });
      env.daemon.store.updateReview(session.id, { base: env.repo.mergeBase, baseRefName: 'main' });
      answer(head, ownReview(head, 'APPROVED', reviewId!));
      await env.daemon.reviewPoller.poll();
      expect(env.daemon.store.review(session.id)?.reviewedBase).toBe(first);
    });

    it('outdates a proposal whose hunk a new base removed before it was stored', async () => {
      const { first, head } = await twoCommits();
      answer(head, { baseRefName: 'develop', baseRefOid: first });
      await env.daemon.reviewPoller.poll();
      // The agent checked these lines against the diff before the new base was pinned.
      await env.daemon.reviewSessions.storeProposals(session.id, [
        {
          sessionId: session.id,
          path: 'changed.txt',
          fromLine: null,
          toLine: 3,
          replyTo: null,
          body: 'An old hunk.',
          origin: 'agent',
          state: 'proposed',
          outdated: false,
          writtenAt: head,
        },
      ]);
      expect(comments().find((each) => each.body === 'An old hunk.')).toMatchObject({
        outdated: true,
      });
    });

    it('lets Submit outdate and hold back a draft whose lines left the diff', async () => {
      const { first, head } = await twoCommits();
      answer(head, { baseRefOid: first });
      await env.daemon.reviewPoller.poll();
      const left = draft({ path: 'changed.txt', toLine: 3, writtenAt: head });
      draft({ path: 'fresh.txt', toLine: 1, writtenAt: head, body: 'Sent.' });
      expect(
        await env.client.request('reviews.submit', {
          sessionId: session.id,
          event: 'comment',
          body: '',
          head,
          base: first,
          baseRefName: 'main',
        }),
      ).toMatchObject({ submitted: 1 });
      expect(env.host.submitted[0]!.threads).toEqual([
        { path: 'fresh.txt', line: 1, startLine: null, body: 'Sent.' },
      ]);
      expect(comments().find((each) => each.id === left.id)).toMatchObject({
        outdated: true,
        state: 'draft',
      });
    });

    function advanceMain() {
      const { git } = env.repo;
      const other = join(env.repo.home, 'other');
      writeFileSync(join(other, 'later.txt'), 'even later\n');
      git(other, 'commit', '-q', '-am', 'even later on main');
      git(other, 'push', '-q', 'origin', 'main');
      return git(other, 'rev-parse', 'HEAD');
    }

    it('stays quiet when a locally available tip keeps the same merge base', async () => {
      // The first read stores the comments and reviews of the pull request.
      answer(env.repo.head);
      await env.daemon.reviewPoller.poll();
      answer(env.repo.head, { baseRefOid: advanceMain() });
      env.repo.git(env.repo.dir, 'fetch', '-q', env.repo.origin, 'main');
      const changed = vi.spyOn(env.daemon.notifier, 'changed');
      await env.daemon.reviewPoller.poll();
      expect(baseRef()).toBe(env.repo.mergeBase);
      expect(env.daemon.store.review(session.id)).toMatchObject({
        base: env.repo.mergeBase,
        baseRefName: 'main',
      });
      expect(changed).not.toHaveBeenCalledWith('reviews', session.id);
    });

    it('blocks the first approval until a new tip on the same branch can be verified', async () => {
      const { repo, client, daemon, host } = env;
      const approve = () =>
        client.request('reviews.submit', {
          sessionId: session.id,
          head: repo.head,
          base: repo.mergeBase,
          event: 'approve',
          body: '',
        });
      answer(repo.head, ownReviews());
      await daemon.reviewPoller.poll();
      const tip = advanceMain();
      answer(repo.head, { ...ownReviews(), baseRefOid: tip });
      const gate = Promise.withResolvers<boolean>();
      const fetch = vi.mocked(fetchCommits).mockClear().mockReturnValueOnce(gate.promise);
      const reading = daemon.reviewPoller.poll();
      try {
        await waitFor(() => fetch.mock.calls.length > 0);
        await expect(approve()).rejects.toMatchObject({ code: 'outdated' });
        expect((await get()).host?.openTarget).toMatchObject({ tip, mergeBase: null });
      } finally {
        gate.resolve(false);
        await reading;
      }
      await expect(approve()).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      await daemon.reviewPoller.poll();
      expect(baseRef()).toBe(repo.mergeBase);
      await approve();
      expect(host.submitted).toHaveLength(1);
    });

    it('keeps the old base when the new base cannot be fetched', async () => {
      answer(env.repo.head, { baseRefName: 'develop', baseRefOid: '0123456789'.repeat(4) });
      await env.daemon.reviewPoller.poll();
      expect(baseRef()).toBe(env.repo.mergeBase);
      expect(env.daemon.store.review(session.id)).toMatchObject({
        base: env.repo.mergeBase,
        baseRefName: 'main',
      });
    });
  });

  it('clears the marks of the files whose diff a new head and a new base changed together', async () => {
    const { fork, git, home } = env.repo;
    // main takes the change of changed.txt, so it leaves the diff, and the head merges main.
    const other = join(home, 'other');
    writeFileSync(join(other, 'changed.txt'), 'one\nTWO\nthree\n');
    git(other, 'commit', '-q', '-am', 'the same change on main');
    git(other, 'push', '-q', 'origin', 'main');
    const tip = git(other, 'rev-parse', 'HEAD');
    git(fork, 'fetch', '-q', 'origin', 'main');
    git(fork, 'merge', '-q', '--no-edit', 'FETCH_HEAD');
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    const head = git(fork, 'rev-parse', 'HEAD');
    for (const path of ['changed.txt', 'added.txt'])
      env.daemon.store.setReviewed(session.id, session.cwd, path, true);
    answer(head, { baseRefOid: tip });
    await env.daemon.reviewPoller.poll();
    expect((await get()).base).toBe(tip);
    expect([...env.daemon.store.reviewedOf(session.id, session.cwd)]).toEqual(['added.txt']);
  });

  it('clears the mark of a binary file that changed again', async () => {
    writeFileSync(join(env.repo.fork, 'image.bin'), Buffer.from([9, 0, 8, 0, 7]));
    const head = push({});
    for (const path of ['image.bin', 'added.txt'])
      env.daemon.store.setReviewed(session.id, session.cwd, path, true);
    answer(head);
    await env.daemon.reviewPoller.poll();
    expect([...env.daemon.store.reviewedOf(session.id, session.cwd)]).toEqual(['added.txt']);
  });

  it('keeps the pending review that a Submit cleared after the read of the poll', async () => {
    answer(env.repo.head, ownReview(env.repo.head, 'PENDING'));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const read = env.host.fetchItems.bind(env.host);
    let held = 0;
    env.host.fetchItems = async (refs) => {
      const answered = await read(refs);
      held += 1;
      if (held === 1) await gate;
      return answered;
    };
    const polling = env.daemon.reviewPoller.poll();
    await waitFor(() => held === 1);
    answer(env.repo.head);
    await env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: 'Done.',
      head: env.repo.head,
    });
    open();
    await polling;
    expect(env.daemon.store.review(session.id)?.pendingReview).toBe(false);
    answer(env.repo.head, ownReview(env.repo.head, 'PENDING'));
    await env.daemon.reviewPoller.poll();
    expect(env.daemon.store.review(session.id)?.pendingReview).toBe(true);
  });

  it('lists the old path of a file rewritten before the review and renamed after it', async () => {
    const reviewed = push({ 'changed.txt': 'a whole new text\n'.repeat(5) });
    answer(reviewed, ownReview(reviewed));
    await env.daemon.reviewPoller.poll();
    const { fork, git } = env.repo;
    git(fork, 'mv', 'changed.txt', 'moved.txt');
    const head = push({});
    answer(head, ownReview(reviewed));
    await env.daemon.reviewPoller.poll();
    expect([...((await get()).changedSinceReview ?? [])].sort()).toEqual([
      'changed.txt',
      'moved.txt',
    ]);
  });

  it('keeps the old head when the new head cannot be fetched, and tries again at the next poll', async () => {
    answer('0123456789'.repeat(4));
    await env.daemon.reviewPoller.poll();
    expect((await get()).head).toBe(env.repo.head);
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    expect((await get()).head).toBe(head);
  });

  it('sets the state of a merged pull request, and neither pins nor sends anything', async () => {
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head, { state: 'MERGED' });
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.pullRequest.state).toBe('merged');
    expect(view.head).toBe(env.repo.head);
    expect(sends().filter((text) => text.includes(NEW_HEAD_TEXT))).toEqual([]);
  });

  it('reads a pull request that was merged before its review started once, with its feedback', async () => {
    env.daemon.store.updateReview(session.id, { state: 'merged' });
    const thread = {
      id: 'PRRT_1',
      isResolved: true,
      isOutdated: false,
      path: 'changed.txt',
      line: 2,
      startLine: null,
      comments: { nodes: [] },
    };
    answer(env.repo.head, {
      state: 'MERGED',
      reviewThreads: { nodes: [thread] },
      ...ownReview(env.repo.head),
    });
    env.host.fail = new Error('offline');
    await env.daemon.reviewPoller.poll();
    env.host.fail = null;
    const reads = env.host.reads.length;
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.hostThreads.map((each) => each.id)).toEqual(['PRRT_1']);
    expect(view.reviewedHead).toBe(env.repo.head);
    expect(view.head).toBe(env.repo.head);
    await env.daemon.reviewPoller.poll();
    expect(env.host.reads).toHaveLength(reads + 1);
  });

  describe('after the pull request ended', () => {
    const HOUR = 60 * 60_000;
    let now: number;

    beforeEach(() => {
      now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now);
    });

    afterEach(() => void vi.mocked(Date.now).mockRestore());

    const listed = async () =>
      (await env.client.request('sessions.list', {})).find(({ id }) => id === session.id)!;
    /** Whether a poll `ms` later reads the pull request. */
    const readsAfter = async (ms: number) => {
      now += ms;
      const reads = env.host.reads.length;
      await env.daemon.reviewPoller.poll();
      return env.host.reads.length > reads;
    };

    it.each(['merged', 'closed'] as const)('tells the apps that it is %s', async (state) => {
      expect((await listed()).review?.ended).toBeUndefined();
      answer(env.repo.head, { state: state.toUpperCase() });
      await env.daemon.reviewPoller.poll();
      expect((await listed()).review?.ended).toBe(state);
    });

    it('reads it at the idle interval for seven days, and then no more', async () => {
      answer(env.repo.head, { state: 'MERGED' });
      await env.daemon.reviewPoller.poll();
      expect(await readsAfter(14 * 60_000)).toBe(false);
      expect(await readsAfter(60_000)).toBe(true);
      expect(await readsAfter(6 * 24 * HOUR)).toBe(true);
      expect(await readsAfter(24 * HOUR)).toBe(false);
    });

    it('does not count from the start again when the daemon restarts', async () => {
      const day = 24 * HOUR;
      env.daemon.store.updateReview(session.id, { state: 'merged', endedAt: now - 8 * day });
      expect(await readsAfter(0)).toBe(false);
      env.daemon.store.updateReview(session.id, { endedAt: now - 6 * day });
      expect(await readsAfter(0)).toBe(true);
    });

    it('goes on with the review when a closed pull request opens again', async () => {
      answer(env.repo.head, { state: 'CLOSED' });
      await env.daemon.reviewPoller.poll();
      answer(env.repo.head);
      expect(await readsAfter(HOUR)).toBe(true);
      expect((await listed()).review?.ended).toBeUndefined();
      expect(await readsAfter(60_000)).toBe(true);
    });

    describe('with a live interval longer than the idle one', () => {
      beforeEach(async () => {
        const config = await env.client.request('config.get', {});
        const github = { enabled: true, liveIntervalMinutes: 60, idleIntervalMinutes: 15 };
        await env.client.request('config.set', { config: { ...config, hosts: { github } } });
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      });

      afterEach(() => void vi.useRealTimers());

      /** Starts the timer of the poller, and gives the first of `minutes` minutes with a read. */
      const firstRead = async (minutes: number) => {
        await env.daemon.reviewPoller.poll();
        env.daemon.reviewPoller.start();
        const reads = env.host.reads.length;
        for (let minute = 1; minute <= minutes; minute++) {
          now += 60_000;
          await vi.advanceTimersByTimeAsync(60_000);
          if (env.host.reads.length > reads) return minute;
        }
        return null;
      };

      it('still reads a merged one at the idle interval', async () => {
        answer(env.repo.head, { state: 'MERGED' });
        expect(await firstRead(60)).toBe(15);
      });

      it('reads an open one at the live interval', async () => {
        answer(env.repo.head);
        expect(await firstRead(61)).toBe(60);
      });
    });
  });

  it('follows the title, the host threads and the pending review of the owner', async () => {
    const thread = {
      id: 'PRRT_1',
      isResolved: false,
      isOutdated: false,
      path: 'changed.txt',
      line: 2,
      startLine: null,
      comments: { nodes: [] },
    };
    answer(env.repo.head, {
      title: 'Faster export, take two',
      reviewThreads: { nodes: [thread] },
      ...ownReview(env.repo.head, 'PENDING'),
    });
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.pullRequest.title).toBe('Faster export, take two');
    expect(view.hostThreads.map((each) => each.id)).toEqual(['PRRT_1']);
    expect(view.pendingReview).toBe(true);
    expect(view.reviewedHead).toBeNull();
  });

  it('keeps only what sessionhub resolved or reopened during the read of a new head', async () => {
    const threads = (line: number, resolvedBy: string | null) => ({
      reviewThreads: {
        nodes: [null, resolvedBy, resolvedBy, null].map((login, index) => ({
          id: `PRRT_${index + 1}`,
          isResolved: login !== null,
          resolvedBy: login && { login },
          isOutdated: false,
          path: 'changed.txt',
          line,
          startLine: null,
          comments: { nodes: [] },
        })),
      },
    });
    answer(env.repo.head, threads(2, null));
    await env.daemon.reviewPoller.poll();
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head, threads(3, 'mona'));
    const fetchItems = env.host.fetchItems.bind(env.host);
    vi.spyOn(env.host, 'fetchItems').mockImplementationOnce(async (refs) => {
      const read = await fetchItems(refs);
      const resolve = (threadId: string, resolved: boolean) =>
        env.client.request('reviews.resolveThread', { sessionId: session.id, threadId, resolved });
      await resolve('PRRT_1', true);
      await resolve('PRRT_2', true);
      await resolve('PRRT_2', false);
      await env.daemon.reviewSessions.resolveForAgent(session.id, 'PRRT_4', true);
      return read;
    });
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.head).toBe(head);
    expect(view.hostThreads).toMatchObject([
      { resolved: true, resolvedBy: 'owner', line: 3 },
      { resolved: false, resolvedBy: null, line: 3 },
      { resolved: true, resolvedBy: 'mona', line: 3 },
      { resolved: true, resolvedBy: 'owner', line: 3 },
    ]);
  });

  it.each([
    ['the same head', false],
    ['a new head', true],
  ])('waits for the author after the owner answered on the host, at %s', async (_, moves) => {
    const comment = (login: string, minute: number) => ({
      id: `${login}-${minute}`,
      body: 'A comment.',
      createdAt: `2026-12-17T10:0${minute}:00Z`,
      state: 'SUBMITTED',
      author: { login, __typename: 'User' },
    });
    const read = async (head: string, ...nodes: unknown[]) => {
      const thread = {
        id: 'PRRT_1',
        isResolved: true,
        resolvedBy: { login: 'mona' },
        isOutdated: false,
        path: 'changed.txt',
        line: 2,
        startLine: null,
        comments: { nodes },
      };
      answer(head, { reviewThreads: { nodes: [thread] } });
      await env.daemon.reviewPoller.poll();
      return (await get()).concerns?.[0]?.group;
    };
    const { head } = env.repo;
    const [asked, fixed, answered] = [comment('owner', 1), comment('mona', 2), comment('owner', 3)];
    expect(await read(head, asked, fixed)).toBe('needs_you');
    const next = moves ? push({ 'added.txt': 'new\nmore\n' }) : head;
    expect(await read(next, asked, fixed, answered)).toBe('waiting');
    expect(await read(next, asked, fixed, answered, comment('mona', 4))).toBe('needs_you');
    const all = [asked, fixed, answered, comment('mona', 4), comment('owner', 5)];
    expect(await read(next, ...all)).toBe('waiting');
  });

  it('takes the commit of the newest review of the owner, and lists the files changed since', async () => {
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head, ownReview(env.repo.head));
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.reviewedHead).toBe(env.repo.head);
    expect(view.changedSinceReview).toEqual(['added.txt']);
  });

  it('leaves out of the changes since the review what only a merge of the base branch brought', async () => {
    const { fork, git, baseTip } = env.repo;
    git(fork, 'fetch', '-q', env.repo.dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged, ownReview(env.repo.head));
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.head).toBe(merged);
    expect(view.base).toBe(baseTip);
    expect(view.changedSinceReview).toEqual([]);
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head, ownReview(env.repo.head));
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual(['added.txt']);
  });

  it('compares again at the next look after a look without a temporary folder', async () => {
    const { fork, git } = env.repo;
    const text = (lines: Record<number, string>) =>
      Array.from({ length: 40 }, (_, index) => `${lines[index + 1] ?? `line ${index + 1}`}\n`).join(
        '',
      );
    const commitOn = (parent: string, lines: Record<number, string>) => {
      git(fork, 'checkout', '-q', '--detach', parent);
      writeFileSync(join(fork, 'long.txt'), text(lines));
      git(fork, 'add', 'long.txt');
      git(fork, 'commit', '-q', '-m', 'long');
      return git(fork, 'rev-parse', 'HEAD');
    };
    const sent: Array<{ oid: string; id: string }> = [];
    const read = async (base: string, head: string, reviewed: string) => {
      if (sent.at(-1)?.oid !== reviewed) sent.push({ oid: reviewed, id: `R_${reviewed}` });
      git(fork, 'push', '-q', '-f', 'origin', `${base}:refs/heads/develop`);
      git(fork, 'push', '-q', '-f', 'origin', `${head}:refs/pull/1/head`);
      answer(head, {
        baseRefName: 'develop',
        baseRefOid: base,
        ...ownReviews(...sent),
      });
      await env.daemon.reviewPoller.poll();
    };
    const base = commitOn(env.repo.head, {});
    const reviewed = commitOn(base, { 5: 'mine' });
    await read(base, reviewed, env.repo.mergeBase);
    await read(base, reviewed, reviewed);
    const newBase = commitOn(base, { 35: 'theirs' });
    await read(newBase, commitOn(newBase, { 5: 'mine', 35: 'theirs' }), reviewed);
    vi.mocked(mergedBlob).mockRejectedValueOnce(new Error('ENOSPC'));
    expect((await get()).changedSinceReview).toEqual(['long.txt']);
    expect((await get()).changedSinceReview).toEqual([]);
  });

  it('takes the base of a review at a commit that it did not read before', async () => {
    const { fork, git, baseTip } = env.repo;
    git(fork, 'fetch', '-q', env.repo.dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged, ownReview(merged));
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual([]);
    expect(env.daemon.store.review(session.id)?.reviewedBase).toBe(baseTip);
  });

  it('takes the base of a review of an unread commit also when the pull request closed after it', async () => {
    const { fork, git, dir, baseTip } = env.repo;
    git(fork, 'fetch', '-q', dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged, { state: 'CLOSED', ...ownReview(merged) });
    await env.daemon.reviewPoller.poll();
    answer(merged, ownReview(merged));
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual([]);
  });

  it('waits with a review of an unread commit until it has the base of that read', async () => {
    const { fork, git, dir, baseTip } = env.repo;
    git(fork, 'fetch', '-q', dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged, { ...ownReview(merged), baseRefOid: '0123456789'.repeat(4) });
    await env.daemon.reviewPoller.poll();
    const waiting = await get();
    expect(waiting.reviewedHead).toBeNull();
    expect(waiting.host?.sentReviews.map(({ id }) => id)).toEqual(['R_1']);
    answer(merged, ownReview(merged));
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual([]);
    expect(env.daemon.store.review(session.id)?.reviewedBase).toBe(baseTip);
  });

  it('lists no file after a review of the commit below a merge of the base that is pinned already', async () => {
    const { fork, git, dir, baseTip, head } = env.repo;
    git(fork, 'fetch', '-q', dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged);
    await env.daemon.reviewPoller.poll();
    expect((await get()).base).toBe(baseTip);
    answer(merged, ownReview(head));
    await env.daemon.reviewPoller.poll();
    expect(await get()).toMatchObject({ reviewedHead: head, changedSinceReview: [] });
  });

  it('counts every file as changed after a review of an unread commit when the base branch changed too', async () => {
    const { fork, git } = env.repo;
    git(fork, 'push', '-q', 'origin', `${env.repo.head}:refs/heads/develop`);
    const head = push({ 'fresh.txt': 'fresh\n' });
    answer(head, {
      baseRefName: 'develop',
      baseRefOid: env.repo.head,
      ...ownReview(head),
    });
    await env.daemon.reviewPoller.poll();
    expect(env.daemon.store.review(session.id)).toMatchObject({
      base: env.repo.head,
      reviewedHead: head,
    });
    expect((await get()).changedSinceReview).toEqual(['fresh.txt']);
  });

  it('lists the files of the old base branch that a new one brings in, after a review of an unread merge', async () => {
    const { fork, git, dir, baseTip, mergeBase } = env.repo;
    git(fork, 'push', '-q', 'origin', `${mergeBase}:refs/heads/develop`);
    git(fork, 'fetch', '-q', dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    git(fork, 'push', '-q', 'origin', 'HEAD:refs/pull/1/head');
    answer(merged, { baseRefName: 'develop', baseRefOid: mergeBase, ...ownReview(merged) });
    await env.daemon.reviewPoller.poll();
    const fromMain = git(fork, 'diff', '--name-only', mergeBase, baseTip).split('\n');
    expect(fromMain).not.toEqual(['']);
    expect((await get()).changedSinceReview).toEqual(expect.arrayContaining(fromMain));
  });

  it('keeps the base of a review whose commit cannot be fetched, for when it can', async () => {
    const { fork, git, dir, baseTip, head } = env.repo;
    git(fork, 'fetch', '-q', dir, baseTip);
    git(fork, 'merge', '-q', '-m', 'merge the base', baseTip);
    const merged = git(fork, 'rev-parse', 'HEAD');
    answer(head, ownReview(merged));
    await env.daemon.reviewPoller.poll();
    await env.daemon.reviewPoller.poll();
    expect(await get()).toMatchObject({ reviewedHead: merged, changedSinceReview: null });
    git(dir, 'fetch', '-q', fork, merged);
    // The main branch changed this file too, so the older base would hide what the push does.
    const onMain = git(fork, 'diff', '--name-only', env.repo.mergeBase, baseTip).split('\n')[0]!;
    git(fork, 'checkout', '-q', '--detach', head);
    git(fork, 'checkout', '-q', baseTip, '--', onMain);
    git(fork, 'commit', '-q', '-m', 'take a file of the base');
    git(fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    const next = git(fork, 'rev-parse', 'HEAD');
    answer(next, { ...ownReview(merged), baseRefOid: env.repo.mergeBase });
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual([onMain]);
  });

  const submit = (patch: { event: 'approve' | 'comment'; body: string }) =>
    env.client.request('reviews.submit', {
      sessionId: session.id,
      head: env.repo.head,
      ...patch,
    });

  it('keeps a review that sessionhub sent over an older one until GitHub lists it', async () => {
    const { head, mergeBase } = env.repo;
    const { reviewId } = await submit({ event: 'approve', body: '' });
    answer(head, ownReview(mergeBase, 'APPROVED', 'R_old'));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(head);
    const listed = [
      { oid: mergeBase, id: 'R_old' },
      { oid: head, id: reviewId! },
    ];
    answer(head, ownReviews(...listed));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(head);
    answer(head, ownReviews(...listed, { oid: mergeBase, id: 'R_new' }));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(mergeBase);
  });

  it('takes a review on GitHub after a Submit whose only comment is deleted', async () => {
    const { head, mergeBase } = env.repo;
    draft();
    const { reviewId } = await submit({ event: 'comment', body: '' });
    answer(
      head,
      ownReviews({ oid: head, id: reviewId!, state: 'COMMENTED' }, { oid: mergeBase, id: 'R_new' }),
    );
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(mergeBase);
  });

  it('tracks reviews on GitHub on either side of a reply from the app', async () => {
    const { head, mergeBase } = env.repo;
    draft({ replyTo: 'PRRT_1', toLine: null, body: 'Agreed.' });
    expect(await submit({ event: 'comment', body: '' })).toMatchObject({ reviewId: null });
    const listed = [
      { oid: mergeBase, id: 'R_old' },
      { oid: head, id: 'PRR_1', state: 'COMMENTED' },
    ];
    answer(head, ownReviews(...listed));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(mergeBase);
    answer(head, ownReviews(...listed, { oid: head, id: 'R_new' }));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(head);
  });

  it('waits for the base of a review also in a record without a covered review', async () => {
    const { head, mergeBase } = env.repo;
    env.daemon.store.updateReview(session.id, { reviewedHead: mergeBase });
    answer(head, { ...ownReview(head), baseRefOid: '0123456789'.repeat(4) });
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(mergeBase);
    answer(head, ownReview(head));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(head);
  });

  it('takes a review of another account after the owner changed the account', async () => {
    const { head, mergeBase } = env.repo;
    answer(head, ownReview(mergeBase));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(mergeBase);
    vi.spyOn(env.host, 'viewer').mockReturnValue('owner-at-work');
    answer(head);
    await env.daemon.reviewPoller.poll();
    answer(head, ownReview(head, 'APPROVED', 'R_work'));
    await env.daemon.reviewPoller.poll();
    expect((await get()).reviewedHead).toBe(head);
  });

  it('takes a review of an older commit that a force push brought back', async () => {
    const { head } = env.repo;
    const next = push({ 'fresh.txt': 'fresh\n' });
    answer(next, ownReview(next));
    await env.daemon.reviewPoller.poll();
    const both = ownReviews({ oid: next }, { oid: head, id: 'R_2' });
    answer(head, both);
    await env.daemon.reviewPoller.poll();
    expect(await get()).toMatchObject({ head, reviewedHead: head, changedSinceReview: [] });
    answer(next, both);
    await env.daemon.reviewPoller.poll();
    expect((await get()).changedSinceReview).toEqual(['fresh.txt']);
  });

  it('gives no files changed since the review when its commit cannot be fetched', async () => {
    const gone = '0123456789'.repeat(4);
    answer(env.repo.head, ownReview(gone));
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.reviewedHead).toBe(gone);
    expect(view.changedSinceReview).toBeNull();
  });

  it('goes on after a failed read of GitHub', async () => {
    env.host.fail = new Error('GitHub is down');
    await env.daemon.reviewPoller.poll();
    env.host.fail = null;
    env.host.answer = () => new Error('NOT_FOUND');
    await env.daemon.reviewPoller.poll();
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    expect((await get()).head).toBe(head);
  });

  it('asks GitHub nothing more until the time that a rate limit of one pull request gives', async () => {
    env.host.answer = () => new RateLimitError('rate limited', Date.now() + 60_000);
    await env.daemon.reviewPoller.poll();
    const reads = env.host.reads.length;
    await env.daemon.reviewPoller.poll();
    expect(env.host.reads).toHaveLength(reads);
  });

  it('keeps the host threads of the pinned head until the new head is pinned', async () => {
    const thread = {
      id: 'PRRT_1',
      isResolved: false,
      isOutdated: false,
      path: 'added.txt',
      line: 2,
      startLine: null,
      comments: { nodes: [] },
    };
    answer('0123456789'.repeat(4), { reviewThreads: { nodes: [thread] } });
    await env.daemon.reviewPoller.poll();
    expect((await get()).hostThreads).toEqual([]);
    const head = push({ 'added.txt': 'top\nnew\n' });
    answer(head, { reviewThreads: { nodes: [thread] } });
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.head).toBe(head);
    expect(view.hostThreads.map((each) => each.id)).toEqual(['PRRT_1']);
  });

  it('pins nothing for a review session archived during a poll', async () => {
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    // The Submit holds the queue of the review while the poll and the archive come in.
    const submitting = env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: '',
      head: env.repo.head,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const head = push({ 'added.txt': 'top\nnew\n' });
    answer(head);
    const polling = env.daemon.reviewPoller.poll();
    const archiving = env.client.request('sessions.archive', {
      sessionId: session.id,
      running: 'archive',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    open();
    await Promise.all([submitting, polling, archiving]);
    expect(
      env.repo.git(env.repo.dir, 'for-each-ref', `refs/sessionhub/reviews/${session.id}/`),
    ).toBe('');
  });

  it('tells the session of a new head at a later poll when its agent did not take the message', async () => {
    vi.mocked(env.daemon.sessions.deliverToAgent).mockResolvedValueOnce(false);
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    await env.daemon.reviewPoller.poll();
    await env.daemon.reviewPoller.poll();
    const sent = sends().filter((text) => text.includes(NEW_HEAD_TEXT));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(`from ${env.repo.head} to ${head}`);
  });

  it('keeps the head that the agent heard of when the queued typing fails later, and sends again', async () => {
    vi.mocked(env.daemon.sessions.deliverToAgent).mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve(false), 100)),
    );
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    expect(env.daemon.store.review(session.id)?.notifiedHead).toBe(env.repo.head);
    await env.daemon.reviewPoller.poll();
    expect(sends().filter((text) => text.includes(NEW_HEAD_TEXT))).toHaveLength(2);
    expect(env.daemon.store.review(session.id)?.notifiedHead).toBe(head);
  });

  it('queues one new-head message at a time, and goes on with the poll', async () => {
    let deliver!: () => void;
    vi.mocked(env.daemon.sessions.deliverToAgent).mockImplementationOnce(
      (_id, _text, { onSubmitted }) =>
        new Promise((resolve) => {
          deliver = () => {
            onSubmitted!();
            resolve(true);
          };
        }),
    );
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    await env.daemon.reviewPoller.poll();
    expect(sends().filter((text) => text.includes(NEW_HEAD_TEXT))).toHaveLength(1);
    expect(env.daemon.store.review(session.id)?.notifiedHead).toBe(env.repo.head);
    deliver();
    await vi.waitFor(() => expect(env.daemon.store.review(session.id)?.notifiedHead).toBe(head));
  });

  it('drops a waiting new-head message once the pull request closed', async () => {
    const deliver = vi.mocked(env.daemon.sessions.deliverToAgent);
    let ready!: () => boolean;
    deliver.mockImplementationOnce(async (_id, _text, options) => {
      ready = options.ready!;
      return false;
    });
    answer(push({ 'added.txt': 'new\nmore\n' }));
    await env.daemon.reviewPoller.poll();
    expect(ready()).toBe(true);
    env.daemon.store.updateReview(session.id, { state: 'closed' });
    expect(ready()).toBe(false);
  });

  it('sends no new-head message once the pull request merged', async () => {
    vi.mocked(env.daemon.sessions.deliverToAgent).mockResolvedValueOnce(false);
    const head = push({ 'added.txt': 'new\nmore\n' });
    answer(head);
    await env.daemon.reviewPoller.poll();
    answer(head, { state: 'MERGED' });
    await env.daemon.reviewPoller.poll();
    expect(sends().filter((text) => text.includes(NEW_HEAD_TEXT))).toHaveLength(1);
  });

  it('shows every file as not reviewed when the commit of the review cannot be read, and keeps the marks', async () => {
    env.daemon.store.setReviewed(session.id, session.cwd, 'changed.txt', true);
    answer(env.repo.head, ownReview('0123456789'.repeat(4)));
    await env.daemon.reviewPoller.poll();
    const view = await get();
    expect(view.changedSinceReview).toBeNull();
    const files = view.workspace.changes.flatMap((change) => change.files);
    expect(files.filter((file) => file.reviewed)).toEqual([]);
    expect([...env.daemon.store.reviewedOf(session.id, session.cwd)]).toEqual(['changed.txt']);
  });

  it('gives the review view only after a change of the review that runs now', async () => {
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    const submitting = env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: 'Keep empty rows in the export.',
      head: env.repo.head,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    let read = false;
    const reading = get().then((view) => ((read = true), view));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(read).toBe(false);
    open();
    await submitting;
    expect((await reading).reviewedHead).toBe(env.repo.head);
  });

  describe('comments on a new head', () => {
    it('moves a rejected comment with its code when the owner undoes the rejection', async () => {
      const { id } = draft({ path: 'added.txt', toLine: 1 });
      const act = (action: 'reject' | 'undo') =>
        env.client.request('reviews.updateComment', { sessionId: session.id, id, action });
      await act('reject');
      answer(push({ 'added.txt': 'top\nnew\n' }));
      await env.daemon.reviewPoller.poll();
      expect(await act('undo')).toMatchObject({ state: 'draft', toLine: 2, outdated: false });
    });

    it('moves a draft with its code, and makes a draft on changed lines outdated', async () => {
      const kept = draft({ path: 'added.txt', toLine: 1 });
      const changed = draft({ path: 'changed.txt', toLine: 2, body: 'On the changed line.' });
      const head = push({ 'added.txt': 'top\nnew\n', 'changed.txt': 'one\nTwo\nthree\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      const byId = new Map(comments().map((each) => [each.id, each]));
      expect(byId.get(kept.id)).toMatchObject({ toLine: 2, outdated: false, writtenAt: head });
      expect(byId.get(changed.id)).toMatchObject({ toLine: 2, outdated: true });
      expect(
        await env.client.request('reviews.submit', {
          sessionId: session.id,
          event: 'comment',
          body: '',
          head,
        }),
      ).toMatchObject({ submitted: 1 });
      expect(env.host.submitted[0]!.threads).toEqual([
        { path: 'added.txt', line: 2, startLine: null, body: 'Keep it lower case.' },
      ]);
    });

    it('makes a draft outdated when its lines left the diff of the pull request', async () => {
      const reverted = draft({ path: 'changed.txt', toLine: 1 });
      const head = push({ 'changed.txt': 'one\ntwo\nthree\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      expect(comments().find((each) => each.id === reverted.id)).toMatchObject({ outdated: true });
    });

    it('moves a private thread with its code, and keeps the old lines of one whose code changed', async () => {
      const ask = (path: string, line: number) =>
        env.client.request('threads.create', {
          sessionId: session.id,
          root: session.cwd,
          path,
          fromLine: null,
          toLine: line,
          body: 'Why?',
          head: env.repo.head,
        });
      const moves = await ask('added.txt', 1);
      const stays = await ask('changed.txt', 2);
      const head = push({ 'added.txt': 'top\nnew\n', 'changed.txt': 'one\nTwo\nthree\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      expect(env.daemon.store.getThread(moves.id)).toMatchObject({ toLine: 2 });
      expect(env.daemon.store.getThread(stays.id)).toMatchObject({ toLine: 2 });
      const heads = env.daemon.store.threadsWrittenAt(session.id);
      expect(heads.get(moves.id)).toBe(head);
      expect(heads.has(stays.id)).toBe(false);
      const threads = new Map((await get()).threads.map((each) => [each.id, each]));
      expect(threads.get(moves.id)!.outdated ?? false).toBe(false);
      expect(threads.get(stays.id)!.outdated).toBe(true);
    });

    it('lets a running poll end before the daemon closes its database, and polls no more after stop', async () => {
      const head = push({ 'added.txt': 'top\nnew\n' });
      answer(head);
      let open!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      const read = env.host.fetchItems.bind(env.host);
      let held = 0;
      env.host.fetchItems = async (refs) => {
        held += 1;
        await gate;
        return read(refs);
      };
      const errors = vi.spyOn(process.stderr, 'write');
      const order: string[] = [];
      const polling = env.daemon.reviewPoller.poll().then(() => order.push('poll'));
      await waitFor(() => held === 1);
      const stopping = env.daemon.stop().then(() => order.push('stop'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(order).toEqual([]);
      open();
      await Promise.all([polling, stopping]);
      expect(order).toEqual(['poll', 'stop']);
      expect(errors.mock.calls.map(([line]) => String(line)).join('')).not.toMatch(/review poll/);
      await env.daemon.reviewPoller.poll();
      expect(held).toBe(1);
    });

    it('stores a proposal of an earlier head only after the change of the review that runs, at the pinned head', async () => {
      const head = push({ 'added.txt': 'top\nnew\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      let open!: () => void;
      env.host.submitGate = new Promise((resolve) => (open = resolve));
      const submitting = env.client.request('reviews.submit', {
        sessionId: session.id,
        event: 'comment',
        body: '',
        head,
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The worktree of the review session is still at the old head.
      const proposing = env.daemon.mcp.call(
        { sessionEnv: session.id, parentPid: 0 },
        'propose_review_comments',
        { comments: [{ path: 'added.txt', line: 1, body: 'An old view.' }] },
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(comments().filter((each) => each.body === 'An old view.')).toEqual([]);
      open();
      await submitting;
      expect(await proposing).toContain('Recorded 1 proposals.');
      const [stored] = comments().filter((each) => each.body === 'An old view.');
      expect(stored).toMatchObject({ toLine: 2, outdated: false, writtenAt: head });
      expect((await get()).comments.find((each) => each.body === 'An old view.')).toMatchObject({
        toLine: 2,
        outdated: false,
      });
    });

    it('takes a proposal written at an earlier pinned head, and moves it to the new head', async () => {
      const head = push({ 'added.txt': 'top\nnew\n' });
      answer(head);
      await env.daemon.reviewPoller.poll();
      // The worktree of the review session is still at the old head.
      const answerText = await proposeComments(
        env.daemon.store,
        env.daemon.notifier,
        env.daemon.store.getSession(session.id)!,
        { comments: [{ path: 'added.txt', line: 1, body: 'An old view.' }] },
      );
      expect(answerText).toContain('Recorded 1 proposals.');
      const view = await get();
      expect(view.comments.find((each) => each.body === 'An old view.')).toMatchObject({
        toLine: 2,
        outdated: false,
      });
    });
  });
});

describe('the expected head of a Reviewed mark', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
  });

  afterEach(() => env.close());

  const mark = (head: string) =>
    env.client.request('files.setReviewed', {
      sessionId: session.id,
      root: session.cwd,
      path: 'changed.txt',
      reviewed: true,
      head,
      base: env.repo.mergeBase,
    });
  const marks = () => [...env.daemon.store.reviewedOf(session.id, session.cwd)];

  it('refuses a mark at the pinned head with another base with outdated', async () => {
    await expect(
      env.client.request('files.setReviewed', {
        sessionId: session.id,
        root: session.cwd,
        path: 'changed.txt',
        reviewed: true,
        head: env.repo.head,
        base: env.repo.baseTip,
      }),
    ).rejects.toMatchObject({ code: 'outdated' });
    expect(marks()).toEqual([]);
  });

  it('stores a mark at the pinned head, and refuses one at another head with outdated', async () => {
    await expect(mark('0123456789'.repeat(4))).rejects.toMatchObject({ code: 'outdated' });
    expect(marks()).toEqual([]);
    await mark(env.repo.head);
    expect(marks()).toEqual(['changed.txt']);
  });

  it('stores a mark only after the change of the review that runs', async () => {
    let open!: () => void;
    env.host.submitGate = new Promise((resolve) => (open = resolve));
    const submitting = env.client.request('reviews.submit', {
      sessionId: session.id,
      event: 'comment',
      body: '',
      head: env.repo.head,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const marking = mark(env.repo.head);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(marks()).toEqual([]);
    open();
    await Promise.all([submitting, marking]);
    expect(marks()).toEqual(['changed.txt']);
  });
});

describe('the expected head of a review question', manyGitCommands, () => {
  let env: Awaited<ReturnType<typeof reviewDaemon>>;
  let session: Session;

  beforeEach(async () => {
    env = await reviewDaemon();
    session = await env.start();
  });

  afterEach(() => env.close());

  const ask = (head: string) =>
    env.client.request('threads.create', {
      sessionId: session.id,
      root: session.cwd,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: 'Why?',
      head,
    });

  it('takes the pinned head, and refuses another head with outdated', async () => {
    expect((await ask(env.repo.head)).toLine).toBe(2);
    await expect(ask(env.repo.mergeBase)).rejects.toMatchObject({ code: 'outdated' });
    expect(env.daemon.store.threadsOf(session.id)).toHaveLength(1);
  });
});
