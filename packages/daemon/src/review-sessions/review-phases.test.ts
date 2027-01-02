import { isReadyForAutopilot, type ReviewView } from '@sessionhub/protocol';
import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview } from '../../test/autoreview.ts';
import { followedReview } from '../../test/followed-review.ts';
import { sessionRecord } from '../../test/helpers.ts';
import { waitFor } from '../../test/review-daemon.ts';
import { fetchCommits, mergeBase } from '../git/git.ts';
import { itemKey, MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';
import { commentsForOwner } from './attention.ts';

vi.mock(import('../git/git.ts'), async (importOriginal) => {
  const git = await importOriginal();
  return { ...git, fetchCommits: vi.fn(git.fetchCommits), mergeBase: vi.fn(git.mergeBase) };
});

function reports(world: ReturnType<typeof followedReview>) {
  const caller = () => ({ sessionEnv: world.session.id, parentPid: 0 });
  const report = (summary = 'The export skips empty rows.') =>
    world.env.daemon.mcp.call(caller(), 'report_status', {
      summary,
      phases: [{ title: 'Review #1', state: 'doing' }],
    });
  const status = async () => {
    // The daemon updates the phases when it delivers the queued review notification.
    await new Promise((resolve) => setImmediate(resolve));
    const overview = await world.env.client.request('overview.get', {
      sessionId: world.session.id,
    });
    return overview.status!;
  };
  const phases = async () => (await status()).phases.map(({ title, state }) => [title, state]);
  const turn = async () =>
    (await world.env.client.request('sessions.list', {})).find(({ id }) => id === world.session.id)!
      .review!.turn;
  const read = async () => JSON.parse(await world.env.daemon.mcp.call(caller(), 'read_status', {}));
  return { report, status, phases, turn, read };
}

describe('the phases of a review session', manyGitCommands, () => {
  const world = followedReview();
  const { asked, assess, comment, decide, poll, thread } = world;
  const { report, status, phases, turn, read } = reports(world);

  function closePullRequest(state: string, head = world.env.repo.head) {
    const closed = { state, closedAt: new Date().toISOString() };
    if (state !== 'MERGED') return closed;
    const { git, origin, baseTip } = world.env.repo;
    const oid = git(
      origin,
      'commit-tree',
      `${head}^{tree}`,
      '-p',
      baseTip,
      '-p',
      head,
      '-m',
      'Merge',
    );
    git(origin, 'update-ref', 'refs/heads/main', oid);
    return { ...closed, baseRefOid: oid, mergeCommit: { oid } };
  }

  it('updates the review before the agent writes its first report', async () => {
    const { client } = world.env;
    world.answer([], { reviews: { nodes: [] } });
    const sessionId = world.session.id;
    const overview = () => client.request('overview.get', { sessionId });
    expect(await overview()).toMatchObject({
      status: null,
      reviewPhases: expect.arrayContaining([
        expect.objectContaining({ title: 'Review the pull request', state: 'doing' }),
      ]),
    });
    await client.request('reviews.submit', {
      sessionId,
      event: 'request_changes',
      body: 'Keep empty rows.',
      head: world.env.repo.head,
    });
    const waiting = expect.objectContaining({ title: 'Wait for the author', state: 'doing' });
    expect((await overview()).reviewPhases).toContainEqual(waiting);
    expect((await read()).phases).toContainEqual(waiting);
    await report();
    expect((await overview()).reviewPhases).toBeUndefined();
    expect((await status()).phases).toContainEqual(waiting);
  });

  it('keeps preview links and drops source files when rebuilding older review phases', async () => {
    const { client, daemon } = world.env;
    const sessionId = world.session.id;
    const url = 'https://example.com/export';
    const preview = daemon.store.addArtifact(sessionId, {
      kind: 'other',
      title: 'Preview',
      path: 'Export.stories.tsx',
      url,
    });
    const links = [
      { kind: 'file' as const, path: 'src/export.ts' },
      { kind: 'artifact' as const, artifactId: preview.id },
    ];
    daemon.store.setStatusPhases(sessionId, [
      {
        title: 'Review notes',
        state: 'waiting',
        items: [{ title: 'Check export', state: 'waiting', links }],
      },
    ]);
    expect((await read()).phases.at(-1).items[0].links).toEqual([url]);
    const overview = await client.request('overview.get', { sessionId });
    const expected = [{ kind: 'web', url }];
    expect(overview.reviewPhases?.at(-1)?.items?.[0]?.links).toEqual(expected);
    const result = await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
      summary: 'Check the export.',
      phases: [{ title: 'Review the pull request', state: 'doing', links: ['src/export.ts'] }],
    });
    expect(result).toContain('explain_changes');
    expect(daemon.store.getReport(sessionId)?.phases.at(-1)?.items?.[0]?.links).toEqual(expected);
    expect((await read()).phases[0].links).toEqual([world.record().url]);
  });

  it('creates linked project steps from the phases before the first briefing', async () => {
    const { client, daemon } = world.env;
    const sessionId = world.session.id;
    const overview = await client.request('overview.get', { sessionId });
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const steps = () => daemon.projects.get(project.id).steps;
    expect(steps().map(({ title }) => title)).toEqual(
      overview.reviewPhases!.map(({ title }) => title),
    );
    const before = await client.request('overview.get', { sessionId });
    expect(before.status).toBeNull();
    expect(before.reviewPhases?.map(({ stepId }) => stepId)).toEqual(steps().map(({ id }) => id));
    await poll([]);
    await report();
    expect((await status()).phases.map(({ stepId }) => stepId)).toEqual(
      steps().map(({ id }) => id),
    );
    expect(steps().map(({ state }) => state)).toEqual(['done', 'doing', 'next', 'next']);
  });

  it('updates the overview when the owner submits feedback from the app', async () => {
    const { client } = world.env;
    world.answer([], { reviews: { nodes: [] } });
    const sessionId = world.session.id;
    await client.request('mcp.call', {
      caller: { sessionEnv: sessionId, parentPid: 0 },
      tool: 'report_status',
      args: { summary: 'The export skips empty rows.' },
    });
    expect(await phases()).toContainEqual(['Review the pull request', 'doing']);
    const changed: string[] = [];
    client.on('changed', (event) => {
      if (event.sessionId === sessionId) changed.push(event.topic);
    });
    await client.request('reviews.submit', {
      sessionId,
      event: 'request_changes',
      body: 'Keep empty rows.',
      head: world.env.repo.head,
    });
    await waitFor(() => changed.includes('overview'));
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
  });

  it.each(['request_changes', 'approve'] as const)(
    'shows a submitted %s while the host still lists the previous review',
    async (event) => {
      await report();
      const { client, repo } = world.env;
      const previous =
        event === 'approve'
          ? world.ownReviews()
          : [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())];
      await poll([], { reviews: { nodes: previous } });
      await client.request('reviews.submit', {
        sessionId: world.session.id,
        event,
        body: event === 'approve' ? '' : 'Keep empty rows.',
        head: repo.head,
      });
      expect(world.record().hostData.sentReviews.at(-1)?.id).toBe('R_1');
      const current = event === 'approve' ? 'Approve the pull request' : 'Wait for the author';
      expect(await phases()).toContainEqual([current, 'doing']);
      if (event === 'request_changes') expect(await turn()).toBe('author');
      if (event === 'approve') {
        expect((await world.view()).approval?.waitsOn).toBe('confirming');
        const writing = (writing: boolean) =>
          client.request('reviews.setWriting', {
            sessionId: world.session.id,
            editor: 'review',
            writing,
          });
        await writing(true);
        expect(await phases()).toContainEqual(['Review changes', 'doing']);
        await writing(false);
        expect(await phases()).toContainEqual([current, 'doing']);
      }
      await poll([], { reviews: { nodes: [...previous, ...world.ownReviews().slice(1)] } });
      expect(await phases()).toContainEqual([current, event === 'approve' ? 'done' : 'doing']);
    },
  );

  it.each([
    ['request_changes', false],
    ['comment', false],
    ['comment', true],
  ] as const)(
    'keeps a pending %s review after a clean assessment (new push: %s)',
    async (event, pushed) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const earlier = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [earlier] };
      await poll([], { reviews });
      await client.request('reviews.submit', {
        sessionId,
        event,
        body: 'Handle empty rows.',
        head: repo.head,
      });
      const comments = {
        totalCount: 1,
        nodes: [comment('a', world.author, 'Can you check this?')],
      };
      const headRefOid = pushed ? repo.pushHead() : repo.head;
      if (pushed) {
        await poll([], { headRefOid, reviews });
        world.setFollowing({ headAt: 0 });
      }
      await poll([], { headRefOid, comments, reviews, reviewDecision: 'APPROVED' });
      await assess({ outcome: 'approve', reason: 'The reply looks good.' });
      expect(await turn()).toBe('author');
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      expect((await world.view()).approval?.waitsOn).toBe('author');
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('next');
      const confirmed = { ...world.ownReviews().at(-1)!, body: 'Handle empty rows.' };
      await poll([], { headRefOid, comments, reviews: { nodes: [earlier, confirmed] } });
      expect(world.record().following.submitted).toBeUndefined();
      expect(await turn()).toBe('agent');
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
    },
  );

  it.each([
    ['APPROVED', 'approve'],
    ['APPROVED', 'wait'],
    ['CHANGES_REQUESTED', 'approve'],
  ] as const)(
    'keeps a manual approval pending after %s unless a reassessment finds work (%s)',
    async (previous, outcome) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const earlier = world.ownReview('R_1', previous, repo.head, new Date().toISOString());
      const reviews = { nodes: [earlier] };
      await poll([], { reviews });
      if (previous === 'APPROVED') expect(await turn()).toBe('approved');
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'approve',
        body: '',
        head: repo.head,
      });
      const comments = { totalCount: 1, nodes: [comment('a', world.author, 'One more detail.')] };
      await poll([], { comments, reviews });
      expect((await world.view()).approval?.waitsOn).toBe('confirming');
      daemon.store.updateSession(sessionId, { state: 'idle' });
      await assess({ outcome, reason: outcome === 'approve' ? 'All clear.' : 'One fix remains.' });
      if (outcome === 'wait') {
        expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
        expect(await turn()).toBe('author');
        expect((await world.view()).approval?.waitsOn).toBe('confirming');
        return;
      }
      expect((await world.view()).advice).toBeNull();
      expect(await phases()).toContainEqual(['Approve the pull request', 'doing']);
      const listed = (await client.request('sessions.list', {})).find(({ id }) => id === sessionId);
      expect(listed?.state).toBe('idle');
      expect(world.alerts).not.toContainEqual(expect.objectContaining({ advice: 'approve' }));
      expect(await turn()).toBeUndefined();
      expect((await world.view()).approval?.waitsOn).toBe('confirming');
      const confirmed = world.ownReview(reviewId!, 'APPROVED', repo.head, new Date().toISOString());
      await poll([], { comments, reviews: { nodes: [earlier, confirmed] } });
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect((await world.view()).approval?.waitsOn).toBe('approved');
      expect(await turn()).toBe('approved');
    },
  );

  it.each([
    ['approve', 'main', 1],
    ['approve', 'develop', 2],
    ['request_changes', 'main', 2],
  ] as const)(
    'checks the pending %s against the target %s before approving automatically',
    async (event, baseRefName, count) => {
      const { client, daemon, host, repo } = world.env;
      const sessionId = world.session.id;
      const reviews = { nodes: world.ownReviews() };
      await poll([], { reviews });
      await client.request('reviews.submit', {
        sessionId,
        event,
        body: event === 'approve' ? '' : 'Keep empty rows.',
        head: repo.head,
        approveWhenSettled: true,
      });
      const comments = { totalCount: 1, nodes: [comment('a', world.author, 'Can you check?')] };
      await poll([], { reviews, baseRefName, comments });
      await assess({ outcome: 'approve', reason: 'Empty rows are present.' });
      await daemon.reviewApprover.run(sessionId);
      expect(host.submitted).toHaveLength(count);
      expect(host.submitted.at(-1)?.event).toBe('approve');
      if (count === 1) expect((await world.view()).approval?.waitsOn).toBe('confirming');
      await poll([], { reviews: { nodes: world.ownReviews() }, baseRefName, comments });
      expect(host.submitted).toHaveLength(count);
      expect((await world.view()).approval?.waitsOn).toBe('approved');
    },
  );

  it.each(['branch', 'merge base'])(
    'stops waiting for an old manual approval when only the %s changes',
    async (change) => {
      const { client, repo } = world.env;
      await report();
      const headRefOid = world.push({ 'extra.txt': 'extra\n' });
      const snapshot = { headRefOid, reviews: { nodes: world.ownReviews() } };
      await poll([], snapshot);
      await client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'approve',
        body: '',
        head: headRefOid,
      });
      await poll([], snapshot);
      expect((await world.view()).approval?.waitsOn).toBe('confirming');

      const target = change === 'branch' ? { baseRefName: 'develop' } : { baseRefOid: repo.head };
      await poll([], { ...snapshot, ...target });
      expect(await turn()).toBe('agent');
      expect((await world.view()).approval?.waitsOn).toBe('agent');
      await assess({ outcome: 'approve', reason: 'The change works on the new target.' });
      expect((await world.view()).approval?.waitsOn).toBe('permission');
      expect(await phases()).toContainEqual(['Approve the pull request', 'waiting']);
    },
  );

  async function sendReply() {
    const { client } = world.env;
    const sessionId = world.session.id;
    await client.request('reviews.addDraft', {
      sessionId,
      replyTo: 'T_1',
      body: 'Thanks for checking.',
      origin: 'you',
    });
    const result = await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body: '',
      head: world.record().head,
    });
    expect(result).toEqual({ submitted: 1, reviewId: null });
    return world.ownReviews().at(-1)!;
  }

  it('keeps the first review and automatic approval waiting after only a reply', async () => {
    await report();
    const threads = [thread('T_1', [comment('c', 'lee')])];
    await poll(threads, { reviews: { nodes: [] } });
    await world.env.client.request('reviews.setPermission', {
      sessionId: world.session.id,
      permission: 'after_review',
    });
    const reply = await sendReply();
    expect(world.record().following.ownReviews).toContain(reply.id);
    const check = async () => {
      expect(await world.view()).toMatchObject({
        reviewedHead: null,
        approval: { permission: 'after_review', waitsOn: 'review' },
      });
      expect((await phases())[0]).toEqual(['Review the pull request', 'waiting']);
    };
    await check();
    await poll(threads, { reviews: { nodes: [reply] } });
    await check();
  });

  function recordLegacyReply(id: string) {
    const { sessionId, head, base, baseRefName, following } = world.record();
    world.env.daemon.store.updateReview(sessionId, {
      reviewedHead: head,
      reviewedBase: base,
      coveredReview: id,
      following: { ...following, reviewedCode: following.code, reviewedBaseRef: baseRefName },
    });
  }

  it.each([null, 'after_review'] as const)(
    'restores the first manual review after a legacy reply with permission %s',
    async (permission) => {
      const threads = [thread('T_1', [comment('c', 'lee')])];
      await poll(threads, { reviews: { nodes: [] } });
      world.setFollowing({ permission });
      const reply = await sendReply();
      recordLegacyReply(reply.id);
      await report();
      expect((await phases())[0]![1]).toBe('done');
      const view = await poll(threads, { reviews: { nodes: [reply] } });
      expect(view).toMatchObject({ reviewedHead: null, approval: { waitsOn: 'review' } });
      expect(world.record()).toMatchObject({
        coveredReview: null,
        reviewedBase: null,
        following: { reviewedBaseRef: null, ownReviews: [reply.id] },
      });
      expect((await phases())[0]![1]).not.toBe('done');
    },
  );

  it.each([false, true])(
    'keeps a legacy inline review while its thread is missing (earlier review: %s)',
    async (earlier) => {
      const { client, daemon } = world.env;
      const sessionId = world.session.id;
      const previous = earlier ? world.ownReviews() : [];
      const head = world.push({ 'added.txt': 'one\n' });
      await poll([], { headRefOid: head, reviews: { nodes: previous } });
      await client.request('reviews.addDraft', {
        sessionId,
        path: 'changed.txt',
        fromLine: null,
        toLine: 2,
        body: 'Keep empty rows.',
        origin: 'you',
        head,
      });
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'comment',
        body: '',
        head,
      });
      const { following } = world.record();
      delete following.submitted;
      delete following.emptyReviewId;
      daemon.store.updateReview(sessionId, { following });
      const reviews = { nodes: [...previous, world.ownReviews().at(-1)!] };
      await poll([], { headRefOid: head, reviews });
      expect(world.record()).toMatchObject({ coveredReview: reviewId, reviewedHead: head });
    },
  );

  it.each([false, true])(
    'keeps a legacy overall review after its body was cleared (earlier review: %s)',
    async (earlier) => {
      const { daemon } = world.env;
      const head = world.push({ 'added.txt': 'one\n' });
      const previous = earlier ? world.ownReviews() : [];
      const review = world.ownReview('R_2', 'COMMENTED', head, new Date().toISOString());
      await poll([], {
        headRefOid: head,
        reviews: { nodes: [...previous, { ...review, body: 'Keep empty rows.' }] },
      });
      const { sessionId, reviewedBase, hostData } = world.record();
      expect(world.record()).toMatchObject({ coveredReview: review.id, reviewedHead: head });
      daemon.store.updateReview(sessionId, {
        hostData: {
          ...hostData,
          sentReviews: hostData.sentReviews.filter(({ id }) => id !== review.id),
        },
      });
      for (const lastEditedAt of [new Date().toISOString(), null]) {
        await poll([], {
          headRefOid: head,
          reviews: { nodes: [...previous, { ...review, lastEditedAt }] },
        });
        expect(world.record()).toMatchObject({
          coveredReview: review.id,
          reviewedHead: head,
          reviewedBase,
        });
      }
    },
  );

  it('restores the earlier reviewed commit when a legacy reply covered a newer push', async () => {
    const threads = [thread('T_1', [comment('c', 'lee')])];
    const reviews = world.ownReviews();
    const earlier = world.env.repo.head;
    const headRefOid = world.push({ 'added.txt': 'one\n' });
    await poll(threads, { headRefOid, reviews: { nodes: [] } });
    const reply = await sendReply();
    recordLegacyReply(reply.id);
    const view = await poll(threads, { headRefOid, reviews: { nodes: [...reviews, reply] } });
    expect(view.reviewedHead).toBe(earlier);
    expect(view.changedSinceReview).toContain('added.txt');
  });

  it.each(['CLOSED', 'MERGED', 'retarget', 'unknown commit'])(
    'checks the approval before a legacy reply against the closing diff (%s)',
    async (change) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const threads = [thread('T_1', [comment('c', 'lee')], 'owner')];
      await poll(threads, { reviews: { nodes: [] } });
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reply = await sendReply();
      recordLegacyReply(reply.id);
      await poll(threads, {
        ...closePullRequest(change === 'MERGED' ? 'MERGED' : 'CLOSED'),
        ...(change === 'retarget' && { baseRefName: 'develop' }),
        reviews: {
          nodes: [change === 'unknown commit' ? { ...approval, commit: null } : approval, reply],
        },
      });
      await status();
      const verified = change === 'CLOSED' || change === 'MERGED';
      expect(world.record().coveredReview).toBe(change === 'unknown commit' ? null : approval.id);
      expect(world.record().following.approvedDiff?.reviewId).toBe(
        verified ? approval.id : undefined,
      );
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
        verified ? 'done' : 'waiting',
      );
    },
  );

  it.each(['app', 'browser'])(
    'keeps a known %s review when its last comment disappears from GitHub',
    async (source) => {
      const { client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      await poll([], { reviews: { nodes: [] } });
      const body = 'Keep empty rows.';
      const id =
        source === 'app'
          ? (
              await client.request('reviews.submit', {
                sessionId,
                head: repo.head,
                event: 'comment',
                body,
              })
            ).reviewId!
          : 'R_1';
      const review = world.ownReview(id, 'COMMENTED', repo.head, new Date().toISOString());
      if (source === 'browser') await poll([], { reviews: { nodes: [{ ...review, body }] } });
      const empty = { reviews: { nodes: [review] } };
      await poll([], empty);
      await poll([], empty);
      expect(world.record()).toMatchObject({ coveredReview: id, reviewedHead: repo.head });
      expect((await phases())[0]![1]).toBe('done');
    },
  );

  it('counts an approval on GitHub first seen at closure after a reply from the app', async () => {
    const { daemon, client, repo } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const threads = [thread('T_1', [asked()], 'owner')];
    await poll(threads);
    const approval = world.ownReview('R_2', 'APPROVED', repo.head, new Date().toISOString());
    const reply = await sendReply();
    await poll(threads, {
      ...closePullRequest('CLOSED'),
      reviews: { nodes: [world.ownReviews()[0]!, approval, reply] },
    });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('done');
  });

  it.each(['confirmed', 'superseded'] as const)(
    'keeps approval pending through a reply until the verdict is %s',
    async (result) => {
      const { client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const earlier = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const threads = [thread('T_1', [asked()], 'owner')];
      await poll(threads, { reviews: { nodes: [earlier] } });
      expect(await turn()).toBe('approved');
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'approve',
        body: '',
        head: repo.head,
      });
      const reply = await sendReply();
      expect(await phases()).toContainEqual(['Approve the pull request', 'doing']);
      await poll(threads, { reviews: { nodes: [earlier, reply] } });
      expect(await turn()).toBeUndefined();
      expect(await phases()).toContainEqual(['Approve the pull request', 'doing']);
      if (result === 'superseded') {
        const newer = world.ownReview(
          'R_3',
          'CHANGES_REQUESTED',
          repo.head,
          new Date().toISOString(),
        );
        await poll(threads, { reviews: { nodes: [earlier, reply, newer] } });
        expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
        expect(await turn()).toBe('author');
      } else {
        const confirmed = world.ownReview(reviewId!, 'APPROVED', repo.head, reply.submittedAt);
        const reviews = { nodes: [earlier, confirmed, reply] };
        await poll(threads, { reviews });
        expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
        expect(await turn()).toBe('approved');
        await poll(threads, { reviews, state: 'CLOSED', closedAt: new Date().toISOString() });
        expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      }
    },
  );

  it.each(['visible', 'removed'])(
    'waits for delayed inline feedback until it is %s',
    async (outcome) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      await poll([], { reviews: { nodes: [approval] } });
      const request = asked();
      await client.request('reviews.addDraft', {
        sessionId,
        path: 'changed.txt',
        fromLine: null,
        toLine: 2,
        body: request.body,
        origin: 'you',
        head: repo.head,
      });
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'comment',
        body: '',
        head: repo.head,
      });
      expect(reviewId).not.toBeNull();
      const discussion = {
        ...thread('T_2', [request]),
        reviewOf: { nodes: [{ pullRequestReview: { id: reviewId! } }] },
      };
      const submitted = world.ownReviews().at(-1)!;
      const idOnly = { nodes: [approval, submitted] };
      await poll([], { reviews: idOnly });
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      expect(step().state).not.toBe('done');
      const reviews = { nodes: [approval, { ...submitted, comments: { totalCount: 1 } }] };
      await poll([], { reviews });
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      expect(step().state).not.toBe('done');
      if (outcome === 'removed') {
        const removed = { nodes: [approval, { ...submitted, comments: { totalCount: 0 } }] };
        await poll([], { reviews: removed });
        expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
        expect(step().state).toBe('done');
        return;
      }
      await poll([discussion], { reviews });
      expect(world.record().hostData.sentReviews.at(-1)?.id).toBe(reviewId);
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      await poll([], { reviews: idOnly });
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it('moves between the author and the reviewer without another status report', async () => {
    await report();
    const first = await status();
    expect(await phases()).toEqual([
      ['Review the pull request', 'doing'],
      ['Wait for the author', 'next'],
      ['Review changes', 'next'],
      ['Approve the pull request', 'next'],
    ]);
    const q = asked();
    await poll([thread('T_1', [q])]);
    const waiting = [
      ['Review the pull request', 'done'],
      ['Wait for the author', 'doing'],
      ['Review changes', 'next'],
      ['Approve the pull request', 'next'],
    ];
    expect(await phases()).toEqual(waiting);
    const a = comment('a', world.author, 'Fixed.');
    await poll([thread('T_1', [q, a])]);
    expect(await phases()).toEqual([
      ['Review the pull request', 'done'],
      ['Wait for the author', 'done'],
      ['Review changes', 'doing'],
      ['Approve the pull request', 'next'],
    ]);
    await assess({ concerns: [decide('T_1', { decision: 'waiting' })] });
    expect(await phases()).toEqual(waiting);
    expect(await status()).toMatchObject({ at: first.at, summary: first.summary });
    await poll([thread('T_1', [q, a, comment('b', world.author)])]);
    await assess({ concerns: [decide('T_1')], outcome: 'approve' });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'waiting']);
    await report('The export now keeps empty rows.');
    expect(await read()).toMatchObject({
      summary: 'The export now keeps empty rows.',
      phases: [
        { state: 'done', links: [world.record().url] },
        { state: 'done' },
        { state: 'done' },
        { title: 'Approve the pull request', state: 'waiting' },
      ],
    });
    await poll([], {
      reviews: {
        nodes: [
          ...world.ownReviews(),
          world.ownReview('R_2', 'APPROVED', world.env.repo.head, new Date().toISOString()),
        ],
      },
    });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
  });

  it('waits for the owner when the changes need another review', async () => {
    await report();
    await poll([]);
    world.setFollowing({ headAt: 0 });
    await assess({ outcome: 'review_again', reason: 'The retry is new.' });
    expect((await phases())[2]).toEqual(['Review changes', 'waiting']);
  });

  it.each(['review_again', 'ask_owner'] as const)(
    'leaves approval open for deferred %s advice',
    async (outcome) => {
      await report();
      const approval = world.ownReview(
        'R_2',
        'APPROVED',
        world.env.repo.head,
        new Date().toISOString(),
      );
      const reviews = { nodes: [...world.ownReviews(), approval] };
      await poll([], { reviews });
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      const patch = { reviews, headRefOid, reviewDecision: 'APPROVED' };
      await poll([], patch);
      world.setFollowing({ headAt: Date.now() - 5 * 60_000 });
      await poll([], patch);
      await assess({ outcome, reason: 'The retry needs a decision.' });
      expect((await world.view()).advice).toBeNull();
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      expect((await world.view()).approval?.waitsOn).toBe('author');
      world.setFollowing({ headAt: 0 });
      await poll([], patch);
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      expect((await world.view()).approval?.waitsOn).toBe(
        outcome === 'ask_owner' ? 'decision' : 'review_again',
      );
    },
  );

  it('shows another review while the agent looks for suggestions', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    vi.mocked(daemon.sessions.deliverToAgent).mockImplementationOnce(async (_id, _text, sent) => {
      sent.beforeSubmit?.();
      sent.onSubmitted?.();
      return true;
    });
    await client.request('reviews.propose', { sessionId });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    const stopped = vi.spyOn(daemon.sessions, 'agentRunning').mockReturnValue(false);
    try {
      await poll([]);
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    } finally {
      stopped.mockRestore();
    }
    daemon.reviewSessions.turnEnded(sessionId, false);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
  });

  it('shows a confirmed approval when the host omits the review commit', async () => {
    await report();
    const approval = world.ownReview(
      'R_1',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    await poll([], {
      reviews: { nodes: [{ ...approval, commit: null }] },
      reviewDecision: 'APPROVED',
    });
    expect(world.record().reviewedHead).toBeNull();
    expect((await world.view()).approval?.waitsOn).toBe('approved');
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    expect(await turn()).toBe('approved');
  });

  it('checks the first diff when an approval without a commit cannot cover the latest push', async () => {
    await report();
    const approval = world.ownReview(
      'R_1',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const snapshot = {
      reviews: { nodes: [{ ...approval, commit: null }] },
      reviewDecision: 'REVIEW_REQUIRED',
      baseRef: { branchProtectionRule: { requireLastPushApproval: true } },
    };
    await poll([], snapshot);
    expect(await turn()).toBe('agent');
    expect(world.sends()).toHaveLength(1);
    expect(world.sends()[0]).toContain('Check the full diff');
    await assess({ outcome: 'approve', reason: 'The current diff works.' });
    await poll([], snapshot);
    expect(world.sends()).toHaveLength(1);
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
  });

  it.each([true, false])(
    'waits for the owner to read a thread the author starts after approval (agent running %s)',
    async (runs) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const approval = world.ownReview(
        'R_2',
        'APPROVED',
        repo.head,
        comment('ok', 'owner').createdAt,
      );
      const reviews = { nodes: [approval] };
      const other = { ...thread('T_2', [comment('other', 'teammate')]), reviewOf: { nodes: [] } };
      await poll([other], { reviews });
      daemon.store.updateSession(sessionId, { state: runs ? 'waiting' : 'idle' });
      const running = vi.spyOn(daemon.sessions, 'agentRunning').mockReturnValue(runs);
      try {
        expect(await turn()).toBe('approved');
        const question = comment('question', world.author, 'Can we drop the fallback?');
        const view = await poll([other, thread('T_1', [question])], { reviews });
        const attention = {
          state: 'needs_you',
          attentionKind: 'review',
          attention: '1 new comment',
        };
        const listed = (await client.request('sessions.list', {})).find(
          ({ id }) => id === sessionId,
        );
        expect(listed).toMatchObject(attention);
        expect((await client.request('overview.get', { sessionId })).session).toMatchObject(
          attention,
        );
        const waiting = expect.objectContaining({
          title: 'Review changes',
          state: 'waiting',
          note: 'Read the new comment in Reviews.',
        });
        expect((await status()).phases).toContainEqual(waiting);
        expect((await read()).phases).toContainEqual(waiting);
        expect(listed?.review?.turn).toBeUndefined();
        expect(view.approval?.waitsOn).toBe('decision');
        expect(world.sends()).toEqual([]);

        await client.request('reviews.markSeen', { sessionId, ids: [question.id] });
        expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
        expect(await turn()).toBe('approved');
        expect((await world.view()).approval?.waitsOn).toBe('approved');

        const edited = {
          ...question,
          body: 'Does the fallback still handle empty rows?',
          lastEditedAt: comment('edit', world.author).createdAt,
        };
        const refresh = () => poll([other, thread('T_1', [edited])], { reviews });
        const alerts = world.alerts.length;
        expect((await refresh()).newComments).toContain(question.id);
        expect((await status()).phases).toContainEqual(waiting);
        expect(await turn()).toBeUndefined();
        await client.request('reviews.markSeen', { sessionId, ids: [question.id] });
        await refresh();
        expect(await turn()).toBe('approved');
        expect(world.alerts).toHaveLength(alerts);
      } finally {
        running.mockRestore();
      }
    },
  );

  it.each(['with approval', 'after approval', 'before confirmation'])(
    'reopens for a new author thread tied with approval and first seen %s',
    async (when) => {
      const { client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const known = comment('known', world.author);
      const question = { ...comment('new', world.author), createdAt: known.createdAt };
      const earlier = thread('earlier', [known]);
      const threads = [earlier, thread('later', [question])];
      const empty = { reviews: { nodes: [] } };
      await poll([earlier], empty);
      let id = 'approved';
      if (when === 'before confirmation') {
        const sent = await client.request('reviews.submit', {
          sessionId,
          head: repo.head,
          event: 'approve',
          body: '',
        });
        id = sent.reviewId!;
        await poll(threads, empty);
      }
      const approval = world.ownReview(id, 'APPROVED', repo.head, known.createdAt);
      const snapshot = { reviews: { nodes: [approval] } };
      if (when === 'after approval') {
        await poll([earlier], snapshot);
        expect(await turn()).toBe('approved');
      }
      const view = await poll(threads, snapshot);
      expect(view.newComments).toEqual([question.id]);
      expect(view.approval?.waitsOn).toBe('decision');
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      await client.request('reviews.markSeen', { sessionId, ids: [question.id] });
      await poll(threads, snapshot);
      expect(await turn()).toBe('approved');
      expect((await world.view()).newComments).toEqual([]);
    },
  );

  it('marks only the edited comment unread when a push arrives with the edit', async () => {
    const first = comment('first', world.author);
    const second = comment('second', world.author);
    const threads = () => [thread('T_1', [first, second])];
    await poll(threads());
    await world.env.client.request('reviews.markSeen', {
      sessionId: world.session.id,
      ids: [first.id, second.id],
    });
    expect((await world.view()).newComments).toEqual([]);
    const head = world.push({ 'added.txt': 'one\n' });
    first.body = 'Is the fallback still needed?';
    const view = await poll(threads(), { headRefOid: head });
    expect(view.head).toBe(head);
    expect(view.newComments).toEqual([first.id]);
  });

  it.each(['thread', 'pull request'])(
    'sends the agent a new author reply on the %s when the approval commit is unknown',
    async (where) => {
      await report();
      const question = asked();
      const approval = world.ownReview('R_1', 'APPROVED', world.env.repo.head, question.createdAt);
      const snapshot = {
        reviews: { nodes: [{ ...approval, commit: null }] },
        reviewDecision: 'APPROVED',
      };
      const inline = where === 'thread';
      await poll(inline ? [thread('T_1', [question])] : [], snapshot);
      expect(world.sends()).toEqual([]);
      expect(await turn()).toBe('approved');
      const reply = comment('reply', world.author, 'Can I drop the fallback?');
      const refresh = () =>
        poll(inline ? [thread('T_1', [question, reply])] : [], {
          ...snapshot,
          ...(!inline && { comments: { totalCount: 1, nodes: [reply] } }),
        });
      await refresh();
      expect(world.sends()).toHaveLength(1);
      expect(world.sends()[0]).toContain(reply.body);
      expect(await turn()).toBe('agent');
      expect((await world.view()).approval?.waitsOn).toBe('agent');
      const running = vi.spyOn(world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
      try {
        expect(await turn()).toBe('stopped');
        expect((await world.view()).approval?.waitsOn).toBe('stopped');
      } finally {
        running.mockRestore();
      }
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(world.record().reviewedHead).toBeNull();
      await assess({
        concerns: inline ? [decide('T_1')] : [],
        outcome: 'approve',
        reason: 'The fallback is optional.',
      });
      await refresh();
      expect(world.sends()).toHaveLength(1);
      expect(await turn()).toBe('approved');
    },
  );

  it.each(['push', 'retarget', 'push and retarget'])(
    'rechecks the diff after a %s when the host omits the approval commit',
    async (change) => {
      const { client, daemon, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [{ ...approval, commit: null }] };
      await poll([], { reviews, reviewDecision: 'APPROVED' });
      await status();
      expect(step().state).toBe('done');
      const snapshot = {
        reviews,
        reviewDecision: 'APPROVED',
        baseRefName: change === 'push' ? 'main' : 'develop',
        headRefOid: change === 'retarget' ? repo.head : world.push({ 'added.txt': 'one\n' }),
      };
      await poll([], snapshot);
      await status();
      expect(step().state).toBe('next');
      expect(await turn()).toBe('agent');
      expect(world.record().reviewedHead).toBeNull();
      if (change !== 'retarget') world.setFollowing({ headAt: Date.now() - 5 * 60_000 });
      await poll([], snapshot);
      expect(world.sends().at(-1)).toContain('Check the full diff');
      await assess({ outcome: 'approve', reason: 'The current diff works.' });
      await status();
      expect(step().state).toBe('done');
      expect(world.record().following.approvedDiff).toBeUndefined();
      await poll([], { ...snapshot, ...closePullRequest('CLOSED') });
      await status();
      expect(step().state).toBe('done');
    },
  );

  it('keeps a late approval without a commit blocked when the new target closes unchecked', async () => {
    const { client, daemon, repo } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const target = {
      headRefOid: world.push({ 'added.txt': 'one\n' }),
      baseRefOid: repo.head,
    };
    await poll([], { ...target, reviews: { nodes: [] } });
    const reviews = { nodes: [{ ...approval, commit: null }] };
    const snapshot = { ...target, reviews, reviewDecision: 'APPROVED' };
    await poll([], snapshot);
    await status();
    expect(step().state).toBe('next');
    await poll([], { ...snapshot, ...closePullRequest('CLOSED') });
    await status();
    expect(step().state).toBe('waiting');
  });

  it.each([
    ['thread', 'earlier'],
    ['pull request', 'earlier'],
    ['thread', 'first in a tie'],
    ['thread', 'last in a tie'],
  ])(
    'checks an author reply on the %s in the same second as approval (other review %s)',
    async (where, order) => {
      await report();
      const question = asked();
      const reply = comment('reply', world.author, 'Can you check this again?');
      const approval = world.ownReview('R_2', 'APPROVED', world.env.repo.head, reply.createdAt);
      const other =
        order === 'earlier'
          ? world.ownReviews()[0]!
          : world.ownReview('R_1', 'COMMENTED', world.env.repo.head, reply.createdAt);
      const inline = where === 'thread';
      await poll(inline ? [thread('T_1', [question, reply])] : [], {
        reviews: { nodes: order === 'last in a tie' ? [approval, other] : [other, approval] },
        ...(!inline && { comments: { totalCount: 1, nodes: [reply] } }),
      });
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(await turn()).toBe('agent');
      expect((await world.view()).approval?.waitsOn).toBe('agent');
      expect(world.sends().at(-1)).toContain(reply.body);
      await assess({
        concerns: inline ? [decide('T_1')] : [],
        outcome: 'approve',
        reason: 'The export includes every row.',
      });
      expect(await turn()).toBe('approved');
      expect((await world.view()).approval?.waitsOn).toBe('approved');
    },
  );

  it('shows approval even if the approving review includes an open suggestion', async () => {
    await report();
    const nit = comment('nit', 'owner', 'Consider renaming this later.');
    const approval = world.ownReview('R_2', 'APPROVED', world.env.repo.head, nit.createdAt);
    const suggestion = {
      ...thread('T_2', [nit]),
      reviewOf: { nodes: [{ pullRequestReview: { id: approval.id } }] },
    };
    const { concerns } = await poll([suggestion], {
      reviews: { nodes: [...world.ownReviews(), approval] },
    });
    expect(concerns).toMatchObject([{ group: 'waiting' }]);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    const bot = { ...comment('check', 'ci'), author: { login: 'ci', __typename: 'Bot' } };
    const withBot = { ...suggestion, comments: { nodes: [nit, bot] } };
    await poll([withBot], {
      reviews: { nodes: [...world.ownReviews(), approval] },
    });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    const request = asked();
    const followUp = world.ownReview('R_3', 'COMMENTED', world.env.repo.head, request.createdAt);
    const reviews = { nodes: [...world.ownReviews(), approval, followUp] };
    const question = {
      ...thread('T_3', [request]),
      reviewOf: { nodes: [{ pullRequestReview: { id: followUp.id } }] },
    };
    await poll([withBot, question], { reviews });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    await world.env.client.request('reviews.settle', {
      sessionId: world.session.id,
      id: 'T_3',
      settled: true,
    });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
  });

  it.each([null, 'ask', 'after_review'] as const)(
    'explains a pending GitHub review before the first manual submission (%s)',
    async (permission) => {
      world.setFollowing({ permission });
      await report();
      const reviews = { nodes: [] };
      await poll([], { reviews, ownPending: { totalCount: 1 } });
      expect((await status()).phases[0]).toMatchObject({
        title: 'Review the pull request',
        state: 'waiting',
        note: 'Submit or discard your pending review on GitHub.',
      });
      await poll([], { reviews, ownPending: { totalCount: 0 } });
      expect((await status()).phases[0]?.note).not.toBe(
        'Submit or discard your pending review on GitHub.',
      );
    },
  );

  it('shows a pending review on the host until the owner discards it', async () => {
    await report();
    const approval = world.ownReview(
      'R_1',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const reviews = { nodes: [approval] };
    await poll([], { reviews });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    await poll([], { reviews, ownPending: { totalCount: 1 } });
    expect((await world.view()).approval?.waitsOn).toBe('pending');
    expect((await status()).phases[2]).toMatchObject({
      title: 'Review changes',
      state: 'waiting',
      note: 'Submit or discard your pending review on GitHub.',
    });
    expect(await turn()).toBeUndefined();
    await poll([], { reviews, ownPending: { totalCount: 0 } });
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    expect(await turn()).toBe('approved');
  });

  it('hands a saved inline draft to the owner when editing stops', async () => {
    const { client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([], { reviews: { nodes: [] } });
    const editor = { sessionId, editor: 'inline' };
    await client.request('reviews.setWriting', { ...editor, writing: true });
    await client.request('reviews.addDraft', {
      sessionId,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: 'Keep empty rows.',
      origin: 'you',
      head: repo.head,
    });
    expect(await phases()).toContainEqual(['Review the pull request', 'doing']);
    await client.request('reviews.setWriting', { ...editor, writing: false });
    expect((await status()).phases[0]).toMatchObject({
      title: 'Review the pull request',
      state: 'waiting',
      note: 'Submit or discard your draft in Changes.',
    });
  });

  it('checks a push before handing a saved draft back to the owner', async () => {
    const { client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approval] };
    await poll([], { reviews });
    expect(await turn()).toBe('approved');
    await client.request('reviews.setOverall', { sessionId, body: 'Keep empty rows.' });
    expect(await turn()).toBeUndefined();
    expect((await world.view()).approval?.waitsOn).toBe('unfinished');
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    const snapshot = {
      reviews,
      reviewDecision: 'APPROVED',
      headRefOid: world.push({ 'added.txt': 'one\n' }),
    };
    await poll([], snapshot);
    expect(await turn()).toBe('agent');
    expect((await world.view()).approval?.waitsOn).toBe('agent');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    world.setFollowing({ headAt: 0 });
    await poll([], snapshot);
    expect(world.sends()).toHaveLength(1);
    await assess({ outcome: 'approve', reason: 'The new file looks good.' });
    await poll([], snapshot);
    expect(world.sends()).toHaveLength(1);
    expect((await status()).phases[2]).toMatchObject({
      title: 'Review changes',
      state: 'waiting',
      note: 'Submit or discard your draft in Changes.',
    });
    expect(await turn()).toBeUndefined();
    expect((await world.view()).approval?.waitsOn).toBe('unfinished');
    await client.request('reviews.setOverall', { sessionId, body: '' });
    expect(await turn()).toBe('approved');
    expect((await world.view()).approval?.waitsOn).toBe('approved');
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it('shows a confirmed approval despite a leftover outdated draft', async () => {
    const { client, repo, daemon } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    const draft = await client.request('reviews.addDraft', {
      sessionId,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: 'Why?',
      origin: 'you',
      head: repo.head,
    });
    daemon.store.updateReviewComment(draft.id, { outdated: true });
    const result = await client.request('reviews.submit', {
      sessionId,
      event: 'approve',
      body: 'Thanks.',
      head: repo.head,
    });
    expect(result.submitted).toBe(0);
    await poll([]);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
  });

  it('keeps waiting for a separate fix after the owner settles a suggestion', async () => {
    await report();
    const at = new Date().toISOString();
    const nit = { ...comment('nit', 'owner', 'Consider renaming this later.'), createdAt: at };
    const approval = world.ownReview('R_2', 'APPROVED', world.env.repo.head, at);
    const reviews = { nodes: [...world.ownReviews(), approval] };
    const threads = [thread('T_2', [nit])];
    await poll(threads, { reviews });
    const promise = comment('fix', world.author, 'One more fix is coming.');
    await poll(threads, { reviews, comments: { totalCount: 1, nodes: [promise] } });
    await assess({
      concerns: [decide('T_2')],
      outcome: 'wait',
      reason: 'The author is preparing one more fix.',
    });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    await world.env.client.request('reviews.settle', {
      sessionId: world.session.id,
      id: 'T_2',
      settled: true,
    });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
  });

  it('recognizes a resolution on the host after approval', async () => {
    await report();
    const approval = world.ownReview(
      'R_2',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const reviews = { nodes: [...world.ownReviews(), approval] };
    await poll([], { reviews });
    const comments = [asked(), comment('answer', world.author, 'I will fix it.')];
    await poll([thread('T_1', comments)], { reviews });
    const { following, head, baseRefName, base } = world.record();
    await world.env.daemon.mcp.call(
      { sessionEnv: world.session.id, parentPid: 0 },
      'assess_review',
      {
        message: following.message,
        head,
        base_branch: baseRefName,
        base,
        concerns: [decide('T_1', { decision: 'waiting' })],
        concerns_only: true,
        outcome: 'wait',
        reason: 'Only the requested change remains.',
      },
    );
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    const { concerns } = await poll([thread('T_1', comments, 'owner')], { reviews });
    expect(concerns).toMatchObject([{ group: 'settled', settledBy: 'you' }]);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
  });

  it('waits for a promised fix after approval unless the owner has a review to finish', async () => {
    await report();
    const approval = world.ownReview(
      'R_2',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const reviews = { nodes: [...world.ownReviews(), approval] };
    await poll([], { reviews });
    const promise = comment('fix', world.author, 'One more fix is coming.');
    const snapshot = { reviews, comments: { totalCount: 1, nodes: [promise] } };
    await poll([], snapshot);
    await assess({ outcome: 'wait', reason: 'The author is preparing one more fix.' });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect((await world.view()).approval?.waitsOn).toBe('author');
    const pending = await poll([], { ...snapshot, ownPending: { totalCount: 1 } });
    expect(pending.approval?.waitsOn).toBe('pending');
    await poll([], { ...snapshot, ownPending: { totalCount: 0 } });
    const overall = (body: string) =>
      world.env.client.request('reviews.setOverall', { sessionId: world.session.id, body });
    await overall('One more question.');
    expect((await world.view()).approval?.waitsOn).toBe('unfinished');
    await overall('');
    expect((await world.view()).approval?.waitsOn).toBe('author');
  });

  it('waits for the author again when the owner reopens an approved concern', async () => {
    await report();
    const approval = world.ownReview(
      'R_2',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const question = { ...asked(), createdAt: new Date(Date.now() - 1000).toISOString() };
    const { concerns } = await poll([thread('T_1', [question])], {
      reviews: { nodes: [...world.ownReviews(), approval] },
    });
    expect(concerns).toMatchObject([{ group: 'settled' }]);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    const decide = (settled: boolean) =>
      world.env.client.request('reviews.settle', {
        sessionId: world.session.id,
        id: 'T_1',
        settled,
      });
    await decide(false);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect(await turn()).toBe('author');
    expect((await world.view()).approval?.waitsOn).toBe('author');
    await decide(true);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    expect(await turn()).toBe('approved');
    expect((await world.view()).approval?.waitsOn).toBe('approved');
  });

  it.each(['APPROVED', 'DISMISSED'])(
    'keeps the automatic approval step open until the host counts the approval (%s)',
    async (state) => {
      const { client, daemon, host } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const before = { reviews: { nodes: world.ownReviews() } };
      await poll([], before);
      await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
      await assess({ outcome: 'approve', reason: 'Everything is settled.' });
      expect((await world.view()).approval?.waitsOn).toBeNull();
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
      expect(await turn()).toBeUndefined();
      await daemon.reviewApprover.run(sessionId);
      expect(host.submitted).toMatchObject([{ event: 'approve' }]);
      expect((await world.view()).approval?.waitsOn).toBe('confirming');
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
      expect(step().state).toBe('doing');
      expect(await turn()).toBeUndefined();
      await poll([], before);
      expect((await world.view()).approval?.waitsOn).toBe('confirming');
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
      expect(step().state).toBe('doing');
      const sent = { ...world.ownReviews().at(-1)!, state };
      const reviews = { nodes: [...before.reviews.nodes, sent] };
      await poll([], { reviews });
      expect(host.submitted).toHaveLength(1);
      if (state === 'DISMISSED') {
        expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
        expect(step().state).not.toBe('done');
        expect(await turn()).not.toBe('approved');
        expect((await world.view()).approval?.waitsOn).not.toBe('approved');
        await poll([], { ...closePullRequest('CLOSED'), reviews });
        await status();
        expect(step().state).toBe('waiting');
        return;
      }
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
      expect((await world.view()).approval?.waitsOn).toBe('approved');
      expect(step().state).toBe('done');
      expect(await turn()).toBe('approved');
    },
  );

  it.each(['with pins', 'without pins'])(
    'waits for a host read before counting a legacy automatic approval on startup (%s)',
    async (format) => {
      const { client, daemon, host } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      await poll([]);
      await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
      await assess({ outcome: 'approve', reason: 'Everything is settled.' });
      await daemon.reviewApprover.run(sessionId);
      const { following, hostData } = world.record();
      const sent = following.approvals.at(-1)!;
      expect(hostData.sentReviews.at(-1)).toMatchObject({ id: sent.reviewId, state: 'approved' });
      if (format === 'with pins') delete following.approvedDiff!.unconfirmed;
      else {
        delete following.approvedDiff;
        delete sent.base;
        delete sent.baseRefName;
      }
      delete sent.sentAt;
      daemon.store.updateReview(sessionId, { following });
      daemon.reviewSessions.reviewChanged(sessionId, daemon.projects);
      expect(step().state).toBe('doing');
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
      expect((await world.view()).approval?.waitsOn).toBe('confirming');
      expect(await turn()).not.toBe('approved');
      await poll([]);
      daemon.reviewSessions.reviewChanged(sessionId, daemon.projects);
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
      expect((await world.view()).approval?.waitsOn).toBe('approved');
      expect(await turn()).toBe('approved');
      expect(host.submitted).toHaveLength(1);
    },
  );

  it('waits for confirmation again when a poll omits a counted automatic approval', async () => {
    const { client, daemon, host } = world.env;
    const sessionId = world.session.id;
    await report();
    const before = { reviews: { nodes: world.ownReviews() } };
    await poll([], before);
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    const confirmed = async () => {
      await poll([]);
      expect(await turn()).toBe('approved');
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
      expect((await world.view()).approval?.waitsOn).toBe('approved');
    };
    await confirmed();
    await poll([], before);
    expect(await turn()).not.toBe('approved');
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
    expect((await world.view()).approval?.waitsOn).toBe('confirming');
    await confirmed();
    expect(host.submitted).toHaveLength(1);
  });

  it('drops a dismissed automatic approval before counting a later browser approval', async () => {
    const { client, daemon, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    await poll([]);
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    const sent = world.ownReviews();
    const nodes = [sent[0]!, { ...sent.at(-1)!, state: 'DISMISSED' }];
    await poll([], { reviews: { nodes } });
    expect(world.record().following.approvedDiff).toBeUndefined();
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    const browser = world.ownReview('R_2', 'APPROVED', repo.head, new Date().toISOString());
    await poll([], {
      reviews: { nodes: [...nodes, { ...browser, commit: null }] },
      reviewDecision: 'APPROVED',
    });
    await assess({ outcome: 'approve', reason: 'The current diff is clean.' });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('done');
    expect(await turn()).toBe('approved');
  });

  it('counts only a later browser approval when the automatic approval is missing', async () => {
    const { client, daemon, repo, host } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const browser = (id: string, at: number) => ({
      ...world.ownReview(id, 'APPROVED', repo.head, new Date(at).toISOString()),
      commit: null,
    });
    const earlier = browser('first', Date.now() - 5000);
    const before = [earlier, ...world.ownReviews()];
    await poll([], { reviews: { nodes: before } });
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    expect(host.submitted).toMatchObject([{ event: 'approve' }]);
    const listed = (nodes: (typeof earlier)[]) =>
      poll([], { reviews: { nodes }, reviewDecision: 'APPROVED' });
    await listed([earlier]);
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    const later = browser('last', Date.now() + 1000);
    await listed([earlier, later]);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    expect(step().state).toBe('done');
    expect(await turn()).toBe('approved');
    expect((await world.view()).approval?.waitsOn).toBe('approved');
    await listed([earlier, later]);
    expect(step().state).toBe('done');
    expect(host.submitted).toHaveLength(1);
  });

  it('confirms an automatic approval listed before a browser approval without a commit', async () => {
    const { client, daemon, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    await poll([]);
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    expect(await phases()).toContainEqual(['Approve the pull request', 'doing']);
    const sent = world.ownReviews();
    const browser = world.ownReview(
      'R_2',
      'APPROVED',
      repo.head,
      new Date(Date.now() + 1000).toISOString(),
    );
    const reviews = { nodes: [...sent, { ...browser, commit: null }] };
    await poll([], { reviews, reviewDecision: 'APPROVED' });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('done');
    expect(await turn()).toBe('approved');
    await poll([], { reviews, reviewDecision: 'APPROVED' });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    await poll([], { reviews, reviewDecision: 'REVIEW_REQUIRED' });
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    expect(await turn()).not.toBe('approved');
    expect((await world.view()).approval?.waitsOn).not.toBe('approved');
  });

  it('shows new feedback sent after Sessionhub approved a review', async () => {
    await report();
    await poll([]);
    const { client, daemon, repo } = world.env;
    const sessionId = world.session.id;
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    await poll([]);
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    const request = asked();
    const followUp = world.ownReview('R_2', 'COMMENTED', repo.head, request.createdAt);
    const discussion = {
      ...thread('T_2', [request]),
      reviewOf: { nodes: [{ pullRequestReview: { id: followUp.id } }] },
    };
    const { approval, concerns, host } = await poll([discussion], {
      reviews: { nodes: [...world.ownReviews(), followUp] },
    });
    expect(host!.sentReviews.at(-1)?.id).toBe(followUp.id);
    expect(concerns).toMatchObject([{ group: 'waiting' }]);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect(approval?.waitsOn).toBe('author');
  });

  it.each(['added', 'restored', 'deleted'])(
    'shows a request %s on the whole PR after approval',
    async (action) => {
      await report();
      const text = 'Retry when the export times out.';
      const request = comment('mine', 'owner', text);
      const talk = { comments: { totalCount: 1, nodes: [request] } };
      const approval = world.ownReview(
        'R_2',
        'APPROVED',
        world.env.repo.head,
        new Date().toISOString(),
      );
      const approved = { reviews: { nodes: [...world.ownReviews(), approval] } };
      if (action === 'restored') {
        request.createdAt = new Date(Date.now() - 1000).toISOString();
        await poll([], talk);
      } else {
        await poll([], approved);
        await poll([], { ...talk, ...approved });
      }
      const point = {
        text,
        quote: text,
        decision: 'waiting' as const,
        author_asks: false,
        answers: [],
        commits: [],
      };
      await assess({ comments: [{ id: 'mine', points: [point] }], concerns_only: true });
      if (action === 'restored') {
        const id = (await world.view()).concerns![0]!.id;
        const edit = (action: 'remove' | 'restore') =>
          world.env.client.request('reviews.editPoint', {
            sessionId: world.session.id,
            id,
            action,
          });
        await edit('remove');
        await poll([], { ...talk, ...approved });
        expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
        await edit('restore');
        await poll([], { ...talk, ...approved });
        await assess({ concerns: [decide(id, { decision: 'waiting' })], concerns_only: true });
      }
      const { concerns } = await world.view();
      expect(concerns).toMatchObject([{ group: 'waiting' }]);
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      if (action === 'deleted') {
        expect((await poll([], approved)).concerns).toEqual([]);
      } else
        await world.env.client.request('reviews.settle', {
          sessionId: world.session.id,
          id: concerns![0]!.id,
          settled: true,
        });
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
    },
  );

  it.each(['ask_owner', 'wait'] as const)(
    'reopens the review when the author edits an answer after approval (%s)',
    async (outcome) => {
      await report();
      const q = asked();
      const answer = comment('answer', world.author, 'No.');
      const wide = (node: typeof answer) => ({ comments: { totalCount: 1, nodes: [node] } });
      const handOver = (answer: 'ask_owner' | 'wait') =>
        assess({
          concerns: [
            decide('T_1', {
              decision: answer === 'wait' ? 'waiting' : 'ask_owner',
              answers: ['answer'],
            }),
          ],
          outcome: answer,
        });
      await poll([thread('T_1', [q])], wide(answer));
      await handOver('ask_owner');
      const after = (ms: number) => new Date(Date.parse(answer.createdAt) + ms).toISOString();
      const reviews = {
        nodes: [
          ...world.ownReviews(),
          world.ownReview('R_2', 'APPROVED', world.env.repo.head, after(500)),
        ],
      };
      await poll([thread('T_1', [q])], { ...wide(answer), reviews });
      expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'done']);
      const edited = { ...answer, body: 'Maybe.', lastEditedAt: after(900) };
      await poll([thread('T_1', [q])], { ...wide(edited), reviews });
      await handOver(outcome);
      expect(await phases()).toContainEqual(
        outcome === 'wait' ? ['Wait for the author', 'doing'] : ['Review changes', 'waiting'],
      );
      expect((await world.view()).approval?.waitsOn).toBe(
        outcome === 'wait' ? 'author' : 'decision',
      );
    },
  );

  it('recognizes a running agent after startup and a restart between polls', async () => {
    const { daemon } = world.env;
    const running = vi.spyOn(daemon.sessions, 'agentRunning').mockReturnValue(false);
    try {
      world.setFollowing({ permission: 'autoreview', owedSince: Date.now() });
      await report();
      expect(await phases()).toContainEqual(['Review the pull request', 'waiting']);
      running.mockReturnValue(true);
      daemon.reviewFollower.announce(world.session.id);
      expect(await phases()).toContainEqual(['Review the pull request', 'doing']);
      running.mockReturnValue(false);
      daemon.notifier.changed('terminals', world.session.id);
      expect(await phases()).toContainEqual(['Review the pull request', 'waiting']);
      running.mockReturnValue(true);
      daemon.reviewFollower.announce(world.session.id);
      expect(await phases()).toContainEqual(['Review the pull request', 'doing']);
    } finally {
      running.mockRestore();
    }
  });

  it('updates the phase when the agent stops and restarts with an unanswered reply', async () => {
    const { client, daemon } = world.env;
    const sessionId = world.session.id;
    await report();
    const q = asked();
    await poll([thread('T_1', [q])]);
    await poll([thread('T_1', [q, comment('a', world.author)])]);
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    await client.request('sessions.stop', { sessionId });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    await client.request('sessions.reopen', { sessionId });
    await waitFor(() => daemon.sessions.agentRunning(sessionId));
    await daemon.reviewPoller.poll();
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
  });

  it('keeps project steps in sync across a new report and an approval', async () => {
    await report();
    const { client } = world.env;
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const before = (await status()).phases.map(({ stepId }) => stepId);
    expect(before.every(Boolean)).toBe(true);
    await report();
    expect((await status()).phases.map(({ stepId }) => stepId)).toEqual(before);
    await poll([]);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    const steps = async () =>
      (await client.request('projects.get', { projectId: project.id })).steps;
    expect((await steps()).map(({ state }) => state)).toEqual(['done', 'doing', 'next', 'next']);
    const reviews = {
      nodes: [
        ...world.ownReviews(),
        world.ownReview('R_2', 'APPROVED', world.env.repo.head, new Date().toISOString()),
      ],
    };
    await poll([], { reviews });
    expect((await status()).phases.map(({ stepId }) => stepId)).toEqual(before);
    expect((await steps()).every(({ state }) => state === 'done')).toBe(true);
    await poll([], { reviews, ...closePullRequest('MERGED') });
    expect((await status()).phases.flatMap(({ stepId }) => stepId ?? [])).toEqual(before);
  });

  it('keeps only the steps still assigned to an archived review', async () => {
    const { client, daemon } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    await status();
    const { id: projectId } = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const steps = () => daemon.projects.get(projectId).steps;
    const linked = () =>
      daemon.store.getStatus(sessionId)!.phases.flatMap(({ stepId }) => stepId ?? []);
    expect(steps().map(({ state }) => state)).toEqual(['done', 'doing', 'next', 'next']);
    expect(linked()).toEqual(steps().map(({ id }) => id));
    await client.request('sessions.archive', { sessionId, running: 'archive' });
    expect(steps().map((step) => step.sessionId)).toEqual([sessionId, null, null, null]);
    expect(linked()).toEqual([steps()[0]!.id]);
    await client.request('projects.delete', { projectId });
    expect(linked()).toEqual([]);
  });

  it('drops all step links from a closed review when its project is deleted', async () => {
    const { client } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    await poll([], closePullRequest('CLOSED'));
    expect((await status()).phases.some(({ stepId }) => stepId)).toBe(true);
    await client.request('projects.delete', { projectId: project.id });
    expect((await read()).phases).not.toContainEqual(
      expect.objectContaining({ step_id: expect.any(String) }),
    );
    expect((await status()).phases.every(({ stepId }) => !stepId)).toBe(true);
  });

  it('finishes a clean manual self-review locally and follows the next push', async () => {
    const { daemon, client, repo, host } = world.env;
    const sessionId = world.session.id;
    daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
    await report();
    const reviews = { nodes: [] };
    const view = await poll([], { reviews });
    expect(view.canFinishSelfReview).toBe(true);
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    await client.request('reviews.finishSelfReview', {
      sessionId,
      head: repo.head,
      base: repo.mergeBase,
      baseRefName: 'main',
    });
    expect(host.submitted).toEqual([]);
    expect((await world.view()).canFinishSelfReview).toBeFalsy();
    expect(world.record()).toMatchObject({ reviewedHead: repo.head, coveredReview: null });
    expect(await phases()).toContainEqual(['Review the pull request', 'done']);
    expect(daemon.projects.get(project.id).steps[0]!.state).toBe('done');
    await poll([], { reviews, headRefOid: world.push({ 'added.txt': 'one\n' }) });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
  });

  it.each(['draft', 'pending', 'retarget', 'other author'])(
    'refuses a local self-review when the review changes (%s)',
    async (change) => {
      const { daemon, client, repo, host } = world.env;
      const sessionId = world.session.id;
      if (change !== 'other author')
        daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await poll([], { reviews: { nodes: [] } });
      if (change === 'draft')
        await client.request('reviews.addDraft', {
          sessionId,
          path: 'changed.txt',
          fromLine: null,
          toLine: 2,
          body: 'Fix this.',
          origin: 'you',
          head: repo.head,
        });
      if (change === 'pending')
        world.answer([], { reviews: { nodes: [] }, ownPending: { totalCount: 1 } });
      if (change === 'retarget')
        world.answer([], { baseRefName: 'develop', reviews: { nodes: [] } });
      await expect(
        client.request('reviews.finishSelfReview', {
          sessionId,
          head: repo.head,
          base: repo.mergeBase,
          baseRefName: 'main',
        }),
      ).rejects.toMatchObject({ code: 'outdated' });
      expect(world.record().reviewedHead).toBeNull();
      expect(host.submitted).toEqual([]);
      if (change === 'draft') expect((await world.view()).comments[0]?.state).toBe('draft');
    },
  );

  function finishSelfReview(view: ReviewView) {
    return world.env.client.request('reviews.finishSelfReview', {
      sessionId: world.session.id,
      head: view.head,
      base: view.base,
      baseRefName: view.pullRequest.baseRefName,
      feedback: view.selfReviewFeedback,
    });
  }

  it.each(['refresh', 'save', 'outdated'])(
    'drains a self-review on shutdown and refuses another finish (%s)',
    async (stage) => {
      const { daemon, host } = world.env;
      daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
      const reviews = { nodes: [] };
      const view = await poll([], { reviews });
      if (stage === 'outdated') world.answer([], { reviews, ownPending: { totalCount: 1 } });
      const release = Promise.withResolvers<void>();
      let held = false;
      if (stage === 'save') {
        const save = daemon.reviewSessions.finishSelfReview.bind(daemon.reviewSessions);
        vi.spyOn(daemon.reviewSessions, 'finishSelfReview').mockImplementationOnce(
          async (...args) => {
            held = true;
            await release.promise;
            return save(...args);
          },
        );
      } else {
        const read = host.fetchItems.bind(host);
        vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
          held = true;
          await release.promise;
          return read(refs);
        });
      }

      const finished = finishSelfReview(view).catch((error: unknown) => error);
      try {
        await waitFor(() => held);
        const stopping = daemon.stop();
        await expect(finishSelfReview(view)).rejects.toMatchObject({ code: 'stopping' });
        await Promise.race([stopping, new Promise((resolve) => setTimeout(resolve, 150))]);
        expect(daemon.store.db.isOpen).toBe(true);
      } finally {
        release.resolve();
      }
      await daemon.stop();
      if (stage === 'outdated') expect(await finished).toMatchObject({ code: 'outdated' });
      else expect(await finished).toBeNull();
      expect(daemon.store.db.isOpen).toBe(false);
    },
  );

  it('rejects a self-review when a newer read takes over before the save', async () => {
    const { daemon, repo } = world.env;
    const sessionId = world.session.id;
    daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
    const reviews = { nodes: [] };
    const first = comment('one', 'sam', 'Looks fine.');
    const before = await poll([], { reviews, comments: { totalCount: 1, nodes: [first] } });
    const service = daemon.reviewSessions;
    const save = service.finishSelfReview.bind(service);
    let newer: Promise<void> | undefined;
    vi.spyOn(service, 'finishSelfReview').mockImplementationOnce(async (...args) => {
      const release = Promise.withResolvers<void>();
      void service.inTurn(sessionId, () => release.promise);
      const turns = vi.spyOn(service, 'inTurn');
      try {
        const nodes = [first, comment('two', 'pat', 'Check the empty export.')];
        world.answer([], { reviews, comments: { totalCount: nodes.length, nodes } });
        newer = daemon.reviewPoller.poll();
        await waitFor(() => turns.mock.calls.length > 0);
        return save(...args);
      } finally {
        turns.mockRestore();
        release.resolve();
      }
    });
    try {
      await expect(finishSelfReview(before)).rejects.toMatchObject({ code: 'outdated' });
    } finally {
      await newer;
    }
    expect(world.record().reviewedHead).toBeNull();
    const current = await world.view();
    expect(current.selfReviewFeedback).not.toBe(before.selfReviewFeedback);
    await finishSelfReview(current);
    expect(world.record().reviewedHead).toBe(repo.head);
  });

  it.each(['review', 'inline', 'edit', 'verdict'])(
    'requires another look at new external feedback before finishing a self-review (%s)',
    async (change) => {
      const { daemon, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      const empty = { nodes: [] };
      const note = comment('question', 'sam', 'Looks fine.');
      const before = await poll([], {
        reviews: empty,
        comments: { totalCount: 1, nodes: [note] },
      });
      expect(before.canFinishSelfReview).toBe(true);
      const review = {
        ...world.ownReview('other', 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
        viewerDidAuthor: false,
        author: note.author,
        body: 'Please fix the export.',
      };
      const edited = {
        ...note,
        body: 'Please fix the export.',
        lastEditedAt: new Date().toISOString(),
      };
      world.answer(change === 'inline' ? [thread('T_1', [comment('new', 'sam')])] : [], {
        reviews: change === 'review' ? { nodes: [review] } : empty,
        comments: { totalCount: 1, nodes: [change === 'edit' ? edited : note] },
        ...(change === 'verdict' && { reviewDecision: 'CHANGES_REQUESTED' }),
      });
      await expect(finishSelfReview(before)).rejects.toMatchObject({ code: 'outdated' });
      expect(world.record().reviewedHead).toBeNull();
      await finishSelfReview(await world.view());
      expect(world.record().reviewedHead).toBe(repo.head);
    },
  );

  it.each(['added', 'replaced', 'dismissed'])(
    'rejects a stale self-review when a textless verdict is %s and changes are still requested',
    async (change) => {
      const { daemon, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      const request = (login: string) => ({
        ...world.ownReview(login, 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
        viewerDidAuthor: false,
        author: { login, __typename: 'User' },
      });
      const first = request('sam');
      const second = request('pat');
      const reviewDecision = 'CHANGES_REQUESTED';
      const before = await poll([], {
        reviewDecision,
        reviews: { nodes: change === 'added' ? [first] : [first, second] },
      });
      expect(before.canFinishSelfReview).toBe(true);
      const current = { ...second };
      if (change === 'replaced') current.id = 'replacement';
      if (change === 'dismissed') current.state = 'DISMISSED';
      world.answer([], { reviewDecision, reviews: { nodes: [first, current] } });
      await expect(finishSelfReview(before)).rejects.toMatchObject({ code: 'outdated' });
      expect(world.record().reviewedHead).toBeNull();
      expect(world.record().hostData.reviews).toEqual([]);
      await finishSelfReview(await world.view());
      expect(world.record().reviewedHead).toBe(repo.head);
    },
  );

  it.each([
    ['later', 'textless', true],
    ['later', 'written', true],
    ['earlier', 'written', false],
    ['tied before', 'textless', false],
    ['tied before', 'written', false],
    ['tied after', 'textless', true],
    ['tied after', 'written', true],
    ['order unknown', 'textless', true],
    ['order unknown', 'written', true],
  ] as const)(
    'follows a change request first seen with the owner’s self-review when %s (%s)',
    async (timing, kind, followUp) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await report();
      const at = Date.now() - 2000;
      const request = (login: string, time: number, body: string) => ({
        ...world.ownReview(login, 'CHANGES_REQUESTED', repo.head, new Date(time).toISOString()),
        viewerDidAuthor: false,
        author: { login, __typename: 'User' },
        body,
      });
      const self = {
        ...world.ownReview('self', 'COMMENTED', repo.head, new Date(at).toISOString()),
        body: 'Reviewed.',
      };
      const time = timing === 'later' ? at + 1000 : timing === 'earlier' ? at - 500 : at;
      const change = request('pat', time, kind === 'textless' ? '' : 'Keep empty rows.');
      const nodes = [request('sam', at - 1000, '')];
      if (timing === 'earlier' || timing === 'tied before') nodes.push(change, self);
      else if (timing === 'order unknown') nodes.push(change);
      else nodes.push(self, change);
      const snapshot = {
        reviews: { nodes },
        ownReviews: { nodes: [self] },
        reviewDecision: 'CHANGES_REQUESTED',
      };
      await poll([], snapshot);
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      const expected = followUp ? 'doing' : 'done';
      expect(await phases()).toContainEqual(['Review changes', expected]);
      expect(step().state).toBe(expected);
      if (followUp) {
        expect(world.sends()).toEqual([expect.stringContaining('requested changes')]);
        await assess({ outcome: 'approve', reason: 'Empty rows already work.' });
      }
      await poll([], snapshot);
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      expect(world.sends()).toHaveLength(followUp ? 1 : 0);
    },
  );

  it.each(['inline', 'reply', 'pull request', 'review'])(
    'sends new and edited external feedback after a manual self-review (%s)',
    async (where) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await report();
      const earlier = comment('C_1', 'sam', 'This looks good.');
      const update = (entry?: ReturnType<typeof comment>) => {
        const reply = entry && where === 'reply' ? [entry] : [];
        const threads = [thread('T_1', [earlier, ...reply])];
        if (entry && where === 'inline') threads.push(thread('T_2', [entry]));
        const comments = entry && where === 'pull request' ? [entry] : [];
        const reviews =
          entry && where === 'review'
            ? [
                {
                  ...world.ownReview(entry.id, 'COMMENTED', repo.head, entry.createdAt),
                  ...entry,
                  viewerDidAuthor: false,
                },
              ]
            : [];
        return poll(threads, {
          comments: { totalCount: comments.length, nodes: comments },
          reviews: { nodes: reviews },
          reviewDecision: null,
        });
      };
      await finishSelfReview(await update());
      if (where === 'reply') {
        const heard = world.record().following.heard!;
        delete heard.externalComments;
        world.setFollowing({ heard });
      }
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      await update();
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      const posted = comment('C_2', 'pat', 'What if the export is empty?');
      const edited = {
        ...posted,
        body: 'Check the headings too.',
        lastEditedAt: new Date().toISOString(),
      };
      for (const entry of [posted, edited]) {
        const sent = world.sends().length;
        await update(entry);
        expect(await phases()).toContainEqual(['Review changes', 'doing']);
        expect(step().state).toBe('doing');
        expect(world.sends()).toHaveLength(sent + 1);
        const message = world.sends().at(-1);
        expect(message).toContain('Feedback from other reviewers');
        expect(message).toContain(entry.body);
        expect(message).toContain('pat');
        expect(message).not.toContain(earlier.body);
        if (where === 'inline' || where === 'reply') expect(message).toContain('changed.txt:2');
        await assess({ outcome: 'approve', reason: 'Empty exports keep their headings.' });
        await update(entry);
        expect(await phases()).toContainEqual(['Review changes', 'done']);
        expect(step().state).toBe('done');
        expect(world.sends()).toHaveLength(sent + 1);
      }
    },
  );

  it.each(['deleted comment', 'resolved thread', 'cleared review'])(
    'reassesses withdrawn feedback after a manual self-review (%s)',
    async (change) => {
      const { daemon, repo } = world.env;
      daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
      await report();
      const empty = { reviews: { nodes: [] }, reviewDecision: null };
      await finishSelfReview(await poll([], empty));
      const question = comment('C_1', 'pat', 'Keep the headings.');
      const update = (withdrawn: boolean) => {
        if (change === 'resolved thread')
          return poll([thread('T_1', [question], withdrawn ? 'pat' : null)], empty);
        if (change === 'cleared review') {
          const review = {
            ...world.ownReview('R_1', 'COMMENTED', repo.head, question.createdAt),
            viewerDidAuthor: false,
            author: question.author,
            body: withdrawn ? '' : question.body,
          };
          return poll([], { ...empty, reviews: { nodes: [review] } });
        }
        return poll(
          [],
          withdrawn ? empty : { ...empty, comments: { totalCount: 1, nodes: [question] } },
        );
      };
      await update(false);
      await assess({ outcome: 'wait', reason: 'Keep the headings.' });
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      const sent = world.sends().length;
      await update(true);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(world.sends()).toHaveLength(sent + 1);
      expect(world.sends().at(-1)).toContain(change === 'cleared review' ? 'R_1' : question.id);
      await assess({ outcome: 'approve', reason: 'The reviewer withdrew the request.' });
      await update(true);
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(world.sends()).toHaveLength(sent + 1);
    },
  );

  it.each(['first', 'second', 'overall', 'aggregate', 'legacy'])(
    'reopens a finished self-review for a change request on the same head (%s)',
    async (kind) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await report();
      const request = (id: string) => ({
        ...world.ownReview(id, 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
        viewerDidAuthor: false,
        author: { login: id, __typename: 'User' },
      });
      const prior = kind === 'second' ? [request('sam')] : [];
      const before = {
        reviews: { nodes: prior },
        reviewDecision: prior.length ? 'CHANGES_REQUESTED' : null,
      };
      await finishSelfReview(await poll([], before));
      if (kind === 'legacy') {
        const heard = world.record().following.heard!;
        delete heard.changeRequests;
        world.setFollowing({ heard });
      }
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      await poll([], before);
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      const sent = world.sends().length;
      const after = {
        reviews: {
          nodes:
            kind === 'aggregate'
              ? []
              : [
                  ...prior,
                  { ...request('pat'), body: kind === 'overall' ? 'Fix empty rows.' : '' },
                ],
        },
        reviewDecision: kind === 'legacy' ? null : 'CHANGES_REQUESTED',
      };
      await poll([], after);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(step().state).toBe('doing');
      expect(world.sends()).toHaveLength(sent + 1);
      expect(world.sends().at(-1)).toContain('requested changes');
      await assess({ outcome: 'approve', reason: 'Empty rows already work.' });
      await poll([], after);
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      expect(world.sends()).toHaveLength(sent + 1);
    },
  );

  it('rechecks a waiting self-review when only a textless change request is dismissed', async () => {
    const { daemon, repo } = world.env;
    daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
    await report();
    await finishSelfReview(await poll([], { reviews: { nodes: [] }, reviewDecision: null }));
    const request = {
      ...world.ownReview('R_1', 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
      viewerDidAuthor: false,
      author: { login: 'sam', __typename: 'User' },
    };
    await poll([], { reviews: { nodes: [request] }, reviewDecision: null });
    await assess({ outcome: 'wait', reason: 'Sam requested changes.' });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    const sent = world.sends().length;
    const dismissed = {
      reviews: { nodes: [{ ...request, state: 'DISMISSED' }] },
      reviewDecision: null,
    };
    await poll([], dismissed);
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    expect(world.sends().at(-1)).toContain('no longer');
    await assess({ outcome: 'approve', reason: 'Sam withdrew the request.' });
    await poll([], dismissed);
    expect(await phases()).toContainEqual(['Review changes', 'done']);
    expect(world.sends()).toHaveLength(sent + 1);
  });

  it.each(['CHANGES_REQUESTED', null])(
    'reassesses a self-review when one of two textless change requests is dismissed (%s)',
    async (reviewDecision) => {
      const { daemon, repo } = world.env;
      daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
      await report();
      await finishSelfReview(await poll([], { reviews: { nodes: [] }, reviewDecision: null }));
      const request = (id: string, login: string) => ({
        ...world.ownReview(id, 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
        viewerDidAuthor: false,
        author: { login, __typename: 'User' },
      });
      const sam = request('R_1', 'sam');
      const pat = request('R_2', 'pat');
      const update = (state: string) =>
        poll([], { reviews: { nodes: [{ ...sam, state }, pat] }, reviewDecision });
      await update('CHANGES_REQUESTED');
      await assess({ outcome: 'wait', reason: 'Address Sam’s request.' });
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      const sent = world.sends().length;

      await update('DISMISSED');
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(world.sends().at(-1)).toContain(sam.id);
      expect(world.sends().at(-1)).not.toContain('no longer requires changes');
      await assess({ outcome: 'wait', reason: 'Address Pat’s request.' });
      await update('DISMISSED');
      expect((await status()).phases).toContainEqual(
        expect.objectContaining({
          title: 'Review changes',
          state: 'waiting',
          note: 'Address Pat’s request.',
        }),
      );
      expect(world.sends()).toHaveLength(sent + 1);
    },
  );

  it.each(['neither', 'request', 'approval', 'both'])(
    'follows the same reviewer’s verdict order in one second with text on %s',
    async (written) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await report();
      await finishSelfReview(await poll([], { reviews: { nodes: [] }, reviewDecision: null }));
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      const at = new Date().toISOString();
      const verdict = (id: string, login: string, state: string, body = '') => ({
        ...world.ownReview(id, state, repo.head, at),
        viewerDidAuthor: false,
        author: { login, __typename: 'User' },
        body,
      });
      const request = written === 'request' || written === 'both' ? 'Keep empty rows.' : '';
      const approval = written === 'approval' || written === 'both' ? 'Looks good.' : '';
      const nodes = [
        verdict('first', 'sam', 'APPROVED'),
        verdict('request', 'sam', 'CHANGES_REQUESTED', request),
        verdict('other', 'pat', 'CHANGES_REQUESTED'),
      ];
      const update = () => poll([], { reviews: { nodes }, reviewDecision: 'CHANGES_REQUESTED' });
      await update();
      expect(world.record().following.heard!.changeRequests!.ids).toEqual(
        expect.arrayContaining(['request', 'other']),
      );
      await assess({ outcome: 'wait', reason: 'Address Sam’s request.' });
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      expect(step().state).toBe('waiting');
      nodes.push(verdict('last', 'sam', 'APPROVED', approval));
      await update();
      expect(world.sends().at(-1)).toContain('review request later approved');
      expect(world.record().following.heard!.changeRequests!.ids).toEqual(['other']);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(step().state).toBe('doing');
      await assess({ outcome: 'wait', reason: 'Address Pat’s request.' });
      await status();
      expect(step().state).toBe('waiting');
    },
  );

  it('rechecks a request when its reviewer approves but another request remains open', async () => {
    const { daemon, repo } = world.env;
    daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
    await report();
    await finishSelfReview(await poll([], { reviews: { nodes: [] }, reviewDecision: null }));
    let at = Date.now() - 10_000;
    const verdict = (id: string, login: string, state: string) => ({
      ...world.ownReview(id, state, repo.head, new Date((at += 1000)).toISOString()),
      viewerDidAuthor: false,
      author: { login, __typename: 'User' },
    });
    const nodes = [
      verdict('R_0', 'sam', 'APPROVED'),
      verdict('R_1', 'sam', 'CHANGES_REQUESTED'),
      verdict('R_2', 'pat', 'CHANGES_REQUESTED'),
    ];
    const update = () => poll([], { reviews: { nodes }, reviewDecision: 'CHANGES_REQUESTED' });
    await update();
    await assess({ outcome: 'wait', reason: 'Address Sam’s request.' });
    const sent = world.sends().length;
    nodes.push(verdict('R_3', 'lee', 'APPROVED'));
    await update();
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    expect(world.sends()).toHaveLength(sent);

    nodes.push(verdict('R_4', 'sam', 'APPROVED'));
    await update();
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    expect(world.sends().at(-1)).toContain('review R_1 later approved');
    expect(world.sends().at(-1)).not.toContain('no longer requires changes');
    await assess({ outcome: 'wait', reason: 'Address Pat’s request.' });
    await update();
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    expect(world.sends()).toHaveLength(sent + 1);
  });

  it.each(['current', 'legacy', 'later approval'])(
    'reassesses an edited change request and its withdrawal on a finished self-review (%s)',
    async (snapshot) => {
      const { daemon, repo, client } = world.env;
      const sessionId = world.session.id;
      daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
      await report();
      const request = {
        ...world.ownReview('R_1', 'CHANGES_REQUESTED', repo.head, new Date().toISOString()),
        viewerDidAuthor: false,
        author: { login: 'sam', __typename: 'User' },
        body: 'Keep empty rows.',
      };
      const initial = { reviews: { nodes: [request] }, reviewDecision: 'CHANGES_REQUESTED' };
      await finishSelfReview(await poll([], initial));
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      await poll([], initial);
      expect(step().state).toBe('done');
      if (snapshot === 'legacy') {
        const heard = world.record().following.heard!;
        delete heard.changeRequests!.versions;
        world.setFollowing({ heard });
      }
      const sent = world.sends().length;
      const edited = {
        ...request,
        body: 'Keep the headings too.',
        lastEditedAt: new Date().toISOString(),
      };
      const changed = { reviews: { nodes: [edited] }, reviewDecision: 'CHANGES_REQUESTED' };
      await poll([], changed);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(step().state).toBe('doing');
      expect(world.sends()).toHaveLength(sent + 1);
      await assess({ outcome: 'wait', reason: 'Keep the headings.' });
      await poll([], changed);
      expect(await phases()).toContainEqual(['Review changes', 'waiting']);
      expect(world.sends()).toHaveLength(sent + 1);
      const cleared =
        snapshot === 'later approval'
          ? {
              reviews: {
                nodes: [
                  edited,
                  {
                    ...request,
                    id: 'R_2',
                    state: 'APPROVED',
                    body: '',
                    submittedAt: new Date().toISOString(),
                  },
                ],
              },
              reviewDecision: 'APPROVED',
            }
          : {
              reviews: { nodes: [{ ...edited, state: 'DISMISSED' }] },
              reviewDecision: null,
            };
      await poll([], cleared);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(step().state).toBe('doing');
      expect(world.sends().at(-1)).toContain('no longer');
      await assess({ outcome: 'approve', reason: 'The headings can stay as they are.' });
      await poll([], cleared);
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      expect(world.sends()).toHaveLength(sent + 2);
    },
  );

  it('finishes a clean self-review without submitting an approval', async () => {
    world.env.daemon.store.updateReview(world.session.id, { isOwn: true });
    world.setFollowing({ permission: 'without_review' });
    const reviews = { nodes: [] };
    await report();
    await poll([], { reviews });
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    expect(await phases()).toContainEqual(['Review the pull request', 'done']);
    expect(await turn()).toBeUndefined();
    expect((await phases()).flat()).not.toContain('Approve the pull request');
    const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
    await poll([], { headRefOid, reviews });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    world.setFollowing({ headAt: 0 });
    await poll([], { headRefOid, reviews });
    await assess({ outcome: 'wait', reason: 'The retry needs a fix.' });
    expect((await status()).phases.at(-1)).toMatchObject({
      title: 'Review changes',
      state: 'waiting',
      note: 'The retry needs a fix.',
    });
  });

  it('keeps a fix on your own pull request open through submission and resolution', async () => {
    const { daemon, client, repo } = world.env;
    const sessionId = world.session.id;
    daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
    await report();
    await poll([], { reviews: { nodes: [] } });
    const request = asked();
    await client.request('reviews.addDraft', {
      sessionId,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: request.body,
      origin: 'you',
      head: repo.head,
    });
    const { reviewId } = await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body: '',
      head: repo.head,
    });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    const discussion = {
      ...thread('T_1', [request]),
      reviewOf: { nodes: [{ pullRequestReview: { id: reviewId! } }] },
    };
    const reviews = { nodes: world.ownReviews().slice(1) };
    await poll([discussion], { reviews });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    await client.request('reviews.settle', { sessionId, id: 'T_1', settled: true });
    await poll([discussion], { reviews });
    await assess({ outcome: 'approve', reason: 'The fix is in.' });
    expect(await phases()).toContainEqual(['Review changes', 'done']);
  });

  it('does not ask the owner to approve their own pull request', async () => {
    world.env.daemon.store.updateReview(world.session.id, { isOwn: true });
    await poll([], { reviews: { nodes: [] } });
    await report();
    expect(await phases()).toEqual([['Review the pull request', 'doing']]);
    await world.env.client.request('reviews.submit', {
      sessionId: world.session.id,
      event: 'comment',
      body: 'Keep empty rows.',
      head: world.env.repo.head,
    });
    const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
    const snapshot = { headRefOid, reviews: { nodes: world.ownReviews().slice(1) } };
    await poll([], snapshot);
    expect(await phases()).toEqual([
      ['Review the pull request', 'done'],
      ['Review changes', 'doing'],
    ]);
    world.setFollowing({ headAt: 0 });
    await poll([], snapshot);
    await assess({ outcome: 'approve', reason: 'Empty rows are present.' });
    expect(await phases()).toContainEqual(['Review changes', 'done']);
    await poll([], { ...snapshot, state: 'CLOSED', closedAt: new Date().toISOString() });
    expect(await phases()).toEqual([
      ['Review the pull request', 'done'],
      ['Review changes', 'done'],
      ['Pull request closed', 'done'],
    ]);
  });

  it('keeps unanswered decisions from older reports until the owner settles them', async () => {
    const { daemon } = world.env;
    const id = world.session.id;
    const older = [
      { title: 'Accept the compatibility risk?', state: 'waiting' as const },
      { title: 'Keep the fallback?', state: 'waiting' as const, note: 'It still has callers.' },
    ];
    daemon.store.setStatus(id, 'Export changes.', older, null);
    daemon.reviewSessions.reviewChanged(id, daemon.projects);
    const approved = world.ownReview(
      'R_1',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const reviews = { nodes: [approved] };
    await poll([], { reviews });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    await report();
    expect((await status()).phases).toEqual(expect.arrayContaining(older));
    await daemon.mcp.call({ sessionEnv: id, parentPid: 0 }, 'report_status', {
      summary: 'Export changes.',
      phases: [{ title: older[0]!.title, state: 'done' }],
    });
    expect(await phases()).toContainEqual([older[0]!.title, 'done']);
    expect(await phases()).toContainEqual([older[1]!.title, 'waiting']);
    await poll([], { reviews, state: 'CLOSED', closedAt: new Date().toISOString() });
    expect(await phases()).toContainEqual([older[1]!.title, 'done']);
    world.answer([], { reviews });
    await daemon.reviewPoller.read(id);
    expect(await phases()).toContainEqual([older[0]!.title, 'done']);
    expect(await phases()).toContainEqual([older[1]!.title, 'waiting']);
  });

  it.each(['doing', 'next'] as const)(
    'keeps a parent open when its earlier item is %s',
    async (state) => {
      const { daemon } = world.env;
      const id = world.session.id;
      const old = {
        title: 'Consider retrying',
        state: 'doing' as const,
        items: [{ title: 'Verify retries', state }],
      };
      daemon.store.setStatus(id, 'Export changes.', [old], null);
      daemon.reviewSessions.reviewChanged(id, daemon.projects);
      await report();
      expect(await phases()).toContainEqual([old.title, state]);
    },
  );

  it('keeps completed titles from earlier reports after a refresh and a new report', async () => {
    const { daemon } = world.env;
    const saved = { title: 'Check retry behavior', state: 'done' as const };
    daemon.store.setStatus(world.session.id, 'Export changes.', [saved], null);
    daemon.reviewSessions.reviewChanged(world.session.id, daemon.projects);
    await report();
    expect(await phases()).toContainEqual([saved.title, 'done']);
  });

  it('keeps completed project steps done when a linked review continues', async () => {
    const { daemon, client } = world.env;
    const id = world.session.id;
    daemon.store.setStatus(
      id,
      'Export changes.',
      [
        { title: 'Check retry behavior', state: 'done' },
        { title: 'Review #1', state: 'doing' },
      ],
      null,
    );
    const project = await client.request('projects.create', { name: 'Export', fromSessionId: id });
    const states = () => daemon.projects.get(project.id).steps.map(({ state }) => state);
    daemon.reviewSessions.reviewChanged(id, daemon.projects);
    await report();
    expect(states()).toEqual(['done', 'doing']);
    const reviews = { nodes: [] };
    await poll([], { state: 'CLOSED', closedAt: new Date().toISOString(), reviews });
    expect(states()).toEqual(['done', 'done']);
    world.answer([], { state: 'OPEN', closedAt: null, reviews });
    await daemon.reviewPoller.read(id);
    await status();
    expect(states()).toEqual(['done', 'doing']);
  });

  it.each(['phase', 'item'])(
    'moves an unfinished approval link from an earlier %s and keeps its notes',
    async (where) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      const title = 'Approve the pull request';
      const note = 'Check the changelog.';
      const pullRequest = world.record().url;
      const links = [
        { kind: 'pr' as const, url: pullRequest, number: 1 },
        { kind: 'file' as const, path: 'changed.txt' },
      ];
      const targets = where === 'phase' ? { links } : { pullRequest };
      daemon.store.setStatus(
        sessionId,
        'Export changes.',
        [{ title, state: 'doing', note, ...targets }],
        null,
      );
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps[0]!;
      const stepId = step().id;
      const expectedLinks = where === 'phase' ? links : links.slice(0, 1);
      if (where === 'item') {
        daemon.store.setStatus(
          sessionId,
          'Export changes.',
          [
            {
              title: 'Review notes',
              state: 'doing',
              items: [{ title, state: 'waiting', note, stepId, ...targets }],
            },
          ],
          null,
        );
      }
      await report();
      const current = (await status()).phases;
      expect(current.find((phase) => phase.title === title)).toMatchObject({
        stepId,
        state: 'next',
      });
      expect(step().links).toEqual(expectedLinks);
      const notes = async () =>
        (await status()).phases
          .flatMap((phase) => [phase, ...(phase.items ?? [])])
          .find((entry) => entry.note === note);
      expect(await notes()).toBeDefined();
      expect((await notes())!.stepId).toBeUndefined();
      await poll([], {
        state: 'CLOSED',
        closedAt: new Date().toISOString(),
        reviews: { nodes: [] },
      });
      await report();
      expect(await notes()).toBeDefined();
      expect(step().state).toBe('waiting');
      expect(step().links).toEqual(expectedLinks);
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      world.answer([], { state: 'OPEN', closedAt: null, reviews: { nodes: [approved] } });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual([title, 'done']);
      expect(step()).toMatchObject({ id: stepId, state: 'done' });
      expect(step().links).toEqual(expectedLinks);
      await poll([], {
        state: 'CLOSED',
        closedAt: new Date().toISOString(),
        reviews: { nodes: [approved] },
      });
      await report();
      expect(step()).toMatchObject({ state: 'done', links: expectedLinks });
    },
  );

  it.each(['Review #1', 'Review the pull request', 'Review changes'])(
    'keeps earlier notes, decisions and project links for "%s" on upgrade',
    async (title) => {
      const { daemon, client } = world.env;
      const id = world.session.id;
      const old = {
        title,
        state: 'doing' as const,
        note: 'Check the old format.',
        links: [{ kind: 'file' as const, path: 'changed.txt' }],
        items: [{ title: 'Keep blank rows?', state: 'waiting' as const }],
      };
      daemon.store.setStatus(id, 'Export changes.', [old], null);
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: id,
      });
      const step = () => daemon.projects.get(project.id).steps[0]!;
      daemon.reviewSessions.reviewChanged(id, daemon.projects);
      await report();
      expect((await status()).phases).toContainEqual(
        expect.objectContaining({
          note: old.note,
          links: old.links,
          items: old.items,
          stepId: step().id,
        }),
      );
      await poll([], {
        reviews: {
          nodes: [
            world.ownReview('R_1', 'APPROVED', world.env.repo.head, new Date().toISOString()),
          ],
        },
      });
      expect((await status()).phases.flatMap((phase) => phase.items ?? [])).toContainEqual({
        title: 'Keep blank rows?',
        state: 'done',
      });
      expect(step().state).toBe('done');
    },
  );

  it.each(['Review the pull request', 'Check retry behavior'])(
    'lets a review link "%s" to a free project step',
    async (title) => {
      const { daemon, client } = world.env;
      const sessionId = world.session.id;
      const projectId = (await client.request('projects.create', { name: 'Export' })).id;
      await client.request('projects.addSession', { sessionId, projectId });
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Check changes', after: null, sessionId: null }],
      });
      const step = () => daemon.projects.get(projectId).steps[0]!;
      const earlier = title === 'Check retry behavior';
      if (earlier)
        daemon.store.setStatus(sessionId, 'Export changes.', [{ title, state: 'done' }], null);
      await report();
      await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
        summary: 'Export changes.',
        phases: [{ title, state: 'done', step_id: step().id }],
      });
      expect(step()).toMatchObject({ sessionId, state: earlier ? 'done' : 'doing' });
      await poll([]);
      expect((await status()).phases.find((phase) => phase.title === title)).toMatchObject({
        stepId: step().id,
        state: 'done',
      });
      expect(step().state).toBe('done');
    },
  );

  it.each([
    [false, 'CLOSED'],
    [true, 'CLOSED'],
    [true, 'MERGED'],
  ] as const)(
    'keeps the project step after reopening (reviewed later: %s, then %s)',
    async (reviewed, state) => {
      const { client, daemon } = world.env;
      const sessionId = world.session.id;
      await report();
      const reviews = { nodes: [] };
      await poll([], { state: 'CLOSED', closedAt: new Date().toISOString(), reviews });
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const steps = () => daemon.projects.get(project.id).steps;
      expect(steps()).toMatchObject([{ title: 'Pull request closed', state: 'done' }]);
      const { id, links } = steps()[0]!;
      expect(links).toHaveLength(1);
      world.answer([], { state: 'OPEN', closedAt: null, reviews });
      await daemon.reviewPoller.read(sessionId);
      await report();
      await status();
      expect(steps()).toMatchObject([{ id, state: 'doing', links }]);
      if (reviewed) await poll([]);
      await poll([], {
        state,
        closedAt: new Date().toISOString(),
        reviews: reviewed ? { nodes: world.ownReviews() } : reviews,
      });
      await status();
      await report();
      expect((await status()).phases.at(-1)).toMatchObject({
        title: `Pull request ${state.toLowerCase()}`,
        state: 'done',
        stepId: id,
      });
      expect(steps()).toMatchObject([{ id, state: 'done', links }]);
    },
  );

  it.each(['before', 'after'])(
    'keeps the closure step open when approval comes %s reopening',
    async (when) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: when === 'before' ? [approved] : [] };
      await report();
      await poll([], { state: 'CLOSED', closedAt: new Date().toISOString(), reviews });
      await status();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const closure = () =>
        daemon.projects.get(project.id).steps.find((step) => step.title === 'Pull request closed')!;
      const { id } = closure();
      const links = (await status()).phases[0]!.links;
      expect(links).toHaveLength(1);
      expect(closure().state).toBe('done');
      world.answer([], { state: 'OPEN', closedAt: null, reviews });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(closure().state).toBe('doing');
      const confirmed = { reviews: { nodes: [approved] } };
      await poll([], confirmed);
      await report();
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect((await status()).phases.at(-1)).toMatchObject({
        title: 'Wait for the pull request to close',
        state: 'doing',
        stepId: id,
        links,
      });
      expect(closure()).toMatchObject({ id, state: 'doing', links });
      await poll([], { ...confirmed, ...closePullRequest('MERGED') });
      expect((await status()).phases.at(-1)).toMatchObject({
        title: 'Pull request merged',
        stepId: id,
      });
      expect(closure()).toMatchObject({ id, state: 'done', links });
    },
  );

  it('keeps skipped approval open and reuses the linked steps when the pull request reopens', async () => {
    const { client, daemon } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const steps = () => daemon.projects.get(project.id).steps;
    const ids = steps().map(({ id }) => id);
    const links = steps()[0]!.links;
    expect(links).toHaveLength(1);
    const reviews = { nodes: [] };
    await poll([], { state: 'CLOSED', closedAt: new Date().toISOString(), reviews });
    expect((await phases()).flat()).not.toContain('Approve the pull request');
    expect(steps().map(({ state }) => state)).toEqual(['done', 'done', 'done', 'waiting']);
    expect(steps()[0]!.links).toEqual(links);
    world.answer([], { state: 'OPEN', closedAt: null, reviews });
    await daemon.reviewPoller.read(world.session.id);
    expect((await status()).phases.map(({ stepId }) => stepId)).toEqual(ids);
    expect(steps().map(({ state }) => state)).toEqual(['doing', 'next', 'next', 'next']);
  });

  it.each([
    ['CLOSED', 'wait'],
    ['MERGED', 'wait'],
    ['MERGED', 'approve'],
  ] as const)(
    'blocks autopilot after the PR is %s until a waiver or a confirmed approval with no later work (%s)',
    async (state, outcome) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const { id: projectId } = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const steps = () => daemon.projects.get(projectId).steps;
      const approval = steps().find((step) => step.title === 'Approve the pull request')!.id;
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Release', after: approval, sessionId: null }],
      });
      const release = () => steps().find((step) => step.title === 'Release')!;
      const stepId = release().id;
      const ready = () => isReadyForAutopilot(release(), steps());
      await client.request('projects.changePlan', {
        projectId,
        changes: [
          { kind: 'wait', stepId, on: approval, reason: 'Release needs approval.' },
          { kind: 'declare', stepId, waitsFor: [approval], repository: null },
        ],
      });
      const earlier = world.ownReview(
        'R_1',
        'APPROVED',
        repo.head,
        new Date(Date.now() - 2000).toISOString(),
      );
      const reviews = { nodes: [earlier] };
      await poll([], { reviews });
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'approve',
        body: '',
        head: repo.head,
      });
      const confirmed = world.ownReview(
        reviewId!,
        'APPROVED',
        repo.head,
        new Date(Date.now() - 1000).toISOString(),
      );
      const comments = { totalCount: 1, nodes: [comment('a', world.author, 'One more detail.')] };
      await poll([], { comments, reviews });
      await assess({
        outcome,
        reason: outcome === 'wait' ? 'One fix remains.' : 'Everything is settled.',
      });
      const closed = { ...closePullRequest(state), comments };
      await poll([], { ...closed, reviews });
      await report();
      expect(ready()).toBe(false);
      if (state === 'MERGED') {
        world.answer([], { ...closed, reviews: { nodes: [earlier, confirmed] } });
        await daemon.reviewPoller.read(sessionId);
        await status();
        expect(ready()).toBe(outcome === 'approve');
      }
      if (outcome === 'wait') {
        await client.request('projects.changePlan', {
          projectId,
          changes: [
            { kind: 'unwait', stepId, on: approval },
            { kind: 'declare', stepId, waitsFor: [], repository: null },
          ],
        });
      }
      expect(ready()).toBe(true);
    },
  );

  it.each(['comment', 'edit', 'inline', 'review body'])(
    'ignores a later %s after closure until the pull request reopens',
    async (kind) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const at = Date.now();
      const time = (ms: number) => new Date(at + ms).toISOString();
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, time(-1000));
      const earlier = { ...comment('c', world.author), createdAt: time(-2000) };
      const initial = {
        reviews: { nodes: [approved] },
        comments: { totalCount: 1, nodes: [earlier] },
      };
      await poll([], initial);
      const state = kind === 'comment' ? 'MERGED' : 'CLOSED';
      const closed = { ...closePullRequest(state), closedAt: time(0) };
      await poll([], { ...initial, ...closed });
      await status();
      expect(step().state).toBe('done');
      const late = { ...asked(), createdAt: time(1000) };
      const threads = kind === 'inline' ? [thread('T_1', [late])] : [];
      const comments =
        kind === 'edit'
          ? [{ ...earlier, body: 'Fix this.', lastEditedAt: time(1000) }]
          : kind === 'comment'
            ? [earlier, { ...comment('reply', world.author), createdAt: time(1000) }]
            : [earlier];
      const posted =
        kind === 'review body'
          ? [
              {
                ...world.ownReview('R_2', 'COMMENTED', repo.head, time(1000)),
                body: 'Fix this.',
                lastEditedAt: time(2000),
              },
            ]
          : [];
      const later = {
        comments: { totalCount: comments.length, nodes: comments },
        reviews: { nodes: [approved, ...posted] },
      };
      world.answer(threads, { ...later, ...closed });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('done');
      if (state === 'MERGED') {
        expect((await world.view()).host!.comments).toHaveLength(2);
        return;
      }
      world.answer(threads, { ...later, state: 'OPEN', closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).not.toBe('done');
    },
  );

  it.each(['owner', 'author', 'cleared'])(
    'keeps approval unverified when a review body first appears after a post-closure edit (%s)',
    async (by) => {
      const { client, daemon, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const at = Date.now();
      const time = (ms: number) => new Date(at + ms).toISOString();
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, time(-2000));
      await poll([], { reviews: { nodes: [approved] } });
      const edited = {
        ...world.ownReview('R_2', 'COMMENTED', repo.head, time(-1000)),
        ...(by !== 'owner' && {
          viewerDidAuthor: false,
          author: { login: world.author, __typename: 'User' },
        }),
        body: by === 'cleared' ? '' : 'Fix the export.',
        lastEditedAt: time(1000),
      };
      const reviews = { nodes: [approved, edited] };
      await poll([], { reviews, state: 'CLOSED', closedAt: time(0) });
      expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('waiting');
      const host = (await world.view()).host!;
      if (by === 'cleared') expect(host.reviews).toEqual([]);
      else
        expect((by === 'author' ? host.reviews : host.sentReviews).at(-1)?.body).toBe(edited.body);
      await daemon.reviewPoller.read(world.session.id);
      await status();
      expect(step().state).toBe('waiting');
      world.answer([], { reviews, state: 'OPEN', closedAt: null });
      await daemon.reviewPoller.read(world.session.id);
      await status();
      expect(step().state === 'done').toBe(by === 'cleared');
    },
  );

  it.each([
    ['author', 'before'],
    ['author', 'after'],
    ['owner', 'before'],
    ['owner', 'after'],
  ])('uses the previous review body only if the %s cleared it %s closure', async (by, when) => {
    const { daemon, client, repo } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const now = Date.now();
    const time = (ms: number) => new Date(now + ms).toISOString();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, time(-3000));
    const request = {
      ...world.ownReview('request', 'COMMENTED', repo.head, time(-2000)),
      ...(by === 'author' && {
        viewerDidAuthor: false,
        author: { login: world.author, __typename: 'User' },
      }),
      body: 'Please fix the export.',
    };
    await poll([], { reviews: { nodes: [approved, request] } });
    const cleared = {
      ...request,
      body: '',
      lastEditedAt: time(when === 'before' ? -1000 : 1000),
    };
    const view = await poll([], {
      state: 'CLOSED',
      closedAt: time(0),
      reviews: { nodes: [approved, cleared] },
    });
    expect(view.host!.reviews).toEqual([]);
    expect(view.host!.sentReviews.map(({ id }) => id)).toEqual([approved.id]);
    await daemon.reviewPoller.read(world.session.id);
    const done = (await phases()).some(
      ([title, state]) => title === 'Approve the pull request' && state === 'done',
    );
    expect(done).toBe(when === 'before');
    expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
      when === 'before' ? 'done' : 'waiting',
    );
  });

  it('keeps the assessment of the closing diff when a comment review arrives after closure', async () => {
    const { daemon, repo } = world.env;
    await report();
    const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const snapshot = {
      reviews: { nodes: [{ ...approval, commit: null }] },
      reviewDecision: 'APPROVED',
      baseRefName: 'develop',
    };
    await poll([], snapshot);
    await assess({ outcome: 'approve', reason: 'The current diff works.' });
    const closed = { ...snapshot, ...closePullRequest('CLOSED') };
    await poll([], closed);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    const after = new Date(Date.parse(closed.closedAt) + 1000).toISOString();
    const late = {
      ...world.ownReview('R_2', 'COMMENTED', repo.head, after),
      body: 'One more detail.',
    };
    world.answer([], { ...closed, reviews: { nodes: [...snapshot.reviews.nodes, late] } });
    await daemon.reviewPoller.read(world.session.id);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it.each(['owner', 'author', 'inline'])(
    'keeps approval unverified when a comment first appears after a post-closure edit (%s)',
    async (by) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const at = Date.now();
      const time = (ms: number) => new Date(at + ms).toISOString();
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, time(-1000));
      const reviews = { nodes: [approved] };
      await poll([], { reviews });
      await status();
      expect(step().state).toBe('done');
      const edited = {
        ...comment('edited', by === 'owner' ? 'owner' : world.author, 'All good now.'),
        createdAt: time(-2000),
        lastEditedAt: time(1000),
      };
      const threads =
        by === 'inline' ? [thread('T_1', [{ ...asked(), createdAt: time(-3000) }, edited])] : [];
      const closed = {
        state: 'CLOSED',
        closedAt: time(0),
        reviews,
        ...(by !== 'inline' && { comments: { totalCount: 1, nodes: [edited] } }),
      };
      const view = await poll(threads, closed);
      expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('waiting');
      const visible = by === 'inline' ? view.hostThreads[0]!.comments : view.host!.comments;
      expect(visible.at(-1)?.body).toBe(edited.body);
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('waiting');
    },
  );

  it('keeps an unread pre-closure edit pending across later edits', async () => {
    const { daemon, repo } = world.env;
    await report();
    const at = Date.now();
    const time = (ms: number) => new Date(at + ms).toISOString();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, time(-2000));
    const reviews = { nodes: [approved] };
    await poll([], { reviews });
    const earlier = {
      ...comment('c', world.author),
      createdAt: time(-3000),
      lastEditedAt: time(-1000),
    };
    const closed = { reviews, state: 'CLOSED', closedAt: time(0) };
    await poll([], { ...closed, comments: { totalCount: 1, nodes: [earlier] } });
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    world.answer([], {
      ...closed,
      comments: { totalCount: 1, nodes: [{ ...earlier, lastEditedAt: time(1000) }] },
    });
    await daemon.reviewPoller.read(world.session.id);
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
  });

  it.each([
    ['CLOSED', 'owner'],
    ['MERGED', 'owner'],
    ['CLOSED', 'author'],
    ['MERGED', 'author'],
  ])(
    'keeps approval blocked after deleting a request on the whole PR when it is %s (%s)',
    async (state, by) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [approved] };
      await poll([], { reviews });
      const request = comment(
        'request',
        by === 'owner' ? by : world.author,
        'Please handle empty rows.',
      );
      const comments = { totalCount: 1, nodes: [request] };
      if (state === 'CLOSED') await poll([], { reviews, comments });
      const closed = { ...closePullRequest(state), reviews, closedAt: request.createdAt };
      await poll([], { ...closed, comments });
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(step().state).toBe('waiting');
      world.answer([], closed);
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).host!.comments).toEqual([]);
      await daemon.reviewPoller.read(sessionId);
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(step().state).toBe('waiting');
      if (state === 'MERGED') return;

      world.answer([], { state: 'OPEN', reviews, closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      await assess({ outcome: 'approve', reason: 'No unanswered requests remain.' });
      world.answer([], {
        ...closed,
        closedAt: new Date(Date.parse(closed.closedAt) + 1000).toISOString(),
      });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each(['before', 'after', 'at the same time as'])(
    'compares a late-listed approval with a deleted question asked %s that approval',
    async (when) => {
      const { daemon, repo } = world.env;
      await report();
      const now = Date.now();
      const time = (ms: number) => new Date(now + ms).toISOString();
      const question = {
        ...comment('c', world.author, 'Can we ship this?'),
        createdAt: time(-2000),
      };
      const closed = { state: 'CLOSED', closedAt: time(0) };
      await poll([], {
        ...closed,
        reviews: { nodes: [] },
        comments: { totalCount: 1, nodes: [question] },
      });
      const approval = world.ownReview(
        'R_1',
        'APPROVED',
        repo.head,
        time(when === 'before' ? -1000 : when === 'after' ? -3000 : -2000),
      );
      world.answer([], { ...closed, reviews: { nodes: [approval] } });
      await daemon.reviewPoller.read(world.session.id);
      expect((await world.view()).host!.comments).toEqual([]);
      const done = (await phases()).some(
        ([title, state]) => title === 'Approve the pull request' && state === 'done',
      );
      expect(done).toBe(when === 'before');
    },
  );

  it.each([
    'approval',
    'change request',
    'written',
    'assessed',
    'inline',
    'edited',
    'partial owner list',
  ])('uses the owner’s last verdict for a linked step when reviews tie (%s)', async (kind) => {
    const { daemon, client, repo } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const at = new Date(Date.now() - 1000).toISOString();
    const approval = world.ownReview('R_1', 'APPROVED', repo.head, at);
    const request = {
      ...world.ownReview('R_2', 'CHANGES_REQUESTED', repo.head, at),
      body: ['written', 'assessed', 'edited'].includes(kind) ? 'Keep empty rows.' : '',
      ...(kind === 'edited' && { lastEditedAt: at }),
    };
    const nodes = kind === 'change request' ? [approval, request] : [request, approval];
    const inline = {
      ...thread('T_1', [{ ...asked(), createdAt: at }]),
      reviewOf: { nodes: [{ pullRequestReview: { id: request.id } }] },
    };
    const threads = kind === 'inline' ? [inline] : [];
    const snapshot = {
      reviews: { nodes: kind === 'partial owner list' ? nodes : nodes.slice(1) },
      ownReviews: { nodes: kind === 'partial owner list' ? [request] : nodes },
    };
    if (kind === 'assessed') {
      await poll([], { reviews: { nodes: [request] } });
      const point = {
        text: request.body,
        quote: request.body,
        decision: 'waiting' as const,
        author_asks: false,
        answers: [],
        commits: [],
      };
      await assess({ comments: [{ id: request.id, points: [point] }], concerns_only: true });
      expect((await world.view()).concerns).toMatchObject([{ group: 'waiting' }]);
    }
    await poll(threads, snapshot);
    await status();
    expect(world.record().coveredReview).toBe(nodes[1]!.id);
    const blocked = kind === 'change request' || kind === 'edited';
    if (blocked) expect(step().state).not.toBe('done');
    else expect(step().state).toBe('done');
    await poll(threads, { ...snapshot, ...closePullRequest('CLOSED') });
    await status();
    expect(step().state).toBe(blocked ? 'waiting' : 'done');
  });

  it.each([
    ['unread', 'waiting'],
    ['read', 'done'],
    ['new at approval', 'waiting'],
    ['known at approval', 'done'],
    ['answered', 'done'],
    ['first listed after closure', 'waiting'],
    ['edited before closure', 'waiting'],
    ['edited after closure', 'done'],
    ['posted after closure', 'done'],
    ['deleted before the first closed poll', 'waiting'],
  ] as const)('checks the unread author thread at closure (%s)', async (when, expected) => {
    const { daemon, client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const approvedAt = comment('ok', 'owner').createdAt;
    const reviews = { nodes: [world.ownReview('R_2', 'APPROVED', repo.head, approvedAt)] };
    const question = comment('question', world.author, 'Can we drop the fallback?');
    if (when === 'known at approval' || when === 'new at approval') question.createdAt = approvedAt;
    const answer = when === 'answered' ? [comment('answer', 'owner')] : [];
    const threads = () => [thread('T_1', [question, ...answer])];
    const edited = when === 'edited before closure' || when === 'edited after closure';
    const deleted = when === 'deleted before the first closed poll';
    if (when === 'known at approval') await poll(threads(), { reviews: { nodes: [] } });
    else if (when === 'read' || edited || deleted) {
      await poll(threads(), { reviews });
      if (!deleted) await client.request('reviews.markSeen', { sessionId, ids: [question.id] });
    } else await poll([], { reviews });
    const edit = comment('edit', world.author).createdAt;
    const closedAt = comment('end', 'owner').createdAt;
    const after = comment('late', world.author).createdAt;
    if (when === 'posted after closure') question.createdAt = after;
    if (edited) {
      question.body = 'What happens to empty rows?';
      question.lastEditedAt = when === 'edited before closure' ? edit : after;
    }
    const closed = { state: 'CLOSED', closedAt, reviews };
    if (when === 'first listed after closure') {
      await poll([], closed);
      world.answer(threads(), closed);
      await daemon.reviewPoller.read(sessionId);
    } else await poll(deleted ? [] : threads(), closed);
    await status();
    expect(step().state).toBe(expected);
    world.answer([], closed);
    await daemon.reviewPoller.read(sessionId);
    await status();
    expect(step().state).toBe(expected);
  });

  it.each([true, false])(
    'checks a tied author thread when GitHub confirms approval after closure (known %s)',
    async (known) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const question = comment('question', world.author);
      const threads = [thread('T_1', [question])];
      const empty = { reviews: { nodes: [] } };
      await poll(known ? threads : [], empty);
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        head: repo.head,
        event: 'approve',
        body: '',
      });
      const closed = { state: 'CLOSED', closedAt: comment('end', 'owner').createdAt };
      await poll(threads, { ...closed, ...empty });
      expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
      const approval = world.ownReview(reviewId!, 'APPROVED', repo.head, question.createdAt);
      world.answer(threads, { ...closed, reviews: { nodes: [approval] } });
      await daemon.reviewPoller.read(sessionId);
      expect((await phases()).flat().includes('Approve the pull request')).toBe(known);
    },
  );

  it.each(['author comment', 'owner comment', 'inline reply', 'separate thread', 'approval text'])(
    'checks unread feedback with the same timestamp as approval at closure (%s)',
    async (kind) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const question = asked();
      const owner = kind === 'owner comment' || kind === 'separate thread';
      const reply = comment('reply', owner ? 'owner' : world.author);
      const approval = world.ownReview('R_2', 'APPROVED', repo.head, reply.createdAt);
      const included = kind === 'approval text';
      if (included) approval.body = 'Looks good.';
      const threads = kind === 'inline reply' ? [thread('T_1', [question, reply])] : [];
      if (kind === 'separate thread') threads.push(thread('T_2', [reply]));
      const comments = kind.endsWith('comment') ? [reply] : [];
      await poll(threads, {
        state: 'CLOSED',
        closedAt: comment('end', 'owner').createdAt,
        reviews: { nodes: [...world.ownReviews(), approval] },
        comments: { totalCount: comments.length, nodes: comments },
      });
      await status();
      const step = daemon.projects.get(project.id).steps.at(-1)!;
      expect(step.state).toBe(included ? 'done' : 'waiting');
    },
  );

  it.each([
    ['CLOSED', 'after', 'first', 'waiting'],
    ['MERGED', 'after', 'first', 'waiting'],
    ['CLOSED', 'after', 'later', 'waiting'],
    ['CLOSED', 'before', 'first', 'done'],
  ] as const)(
    'checks a deleted reply on a %s PR against a late approval (posted %s approval, seen on a %s poll)',
    async (state, when, seen, expected) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const question = asked();
      const earlier = world.ownReview(
        'R_2',
        'APPROVED',
        repo.head,
        comment('ok', 'owner').createdAt,
      );
      const reviews = { nodes: [...world.ownReviews(), earlier] };
      const initial = thread('T_1', [question]);
      await poll([initial], { reviews });
      const post = () => comment('reply', world.author, 'Can you check this again?');
      const before = when === 'before' ? post() : null;
      const { reviewId } = await client.request('reviews.submit', {
        sessionId,
        event: 'approve',
        body: '',
        head: repo.head,
      });
      const approval = world.ownReview(
        reviewId!,
        'APPROVED',
        repo.head,
        comment('approved', 'owner').createdAt,
      );
      const reply = before ?? post();
      const closed = { ...closePullRequest(state), closedAt: comment('end', 'owner').createdAt };
      if (seen === 'later') await poll([initial], { ...closed, reviews });
      world.answer([thread('T_1', [question, reply])], { ...closed, reviews });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('waiting');
      world.answer([initial], { ...closed, reviews });
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).hostThreads[0]!.comments).toHaveLength(1);
      await status();
      expect(step().state).toBe('waiting');
      world.answer([initial], { ...closed, reviews: { nodes: [...reviews.nodes, approval] } });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe(expected);
    },
  );

  it.each(['reply', 'edit', 'post-closure reply'])(
    'checks delayed inline feedback against the time of closure (%s)',
    async (kind) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const question = asked();
      const original = comment('reply', world.author, 'Fixed.');
      const approval = world.ownReview(
        'R_2',
        'APPROVED',
        repo.head,
        comment('ok', 'owner').createdAt,
      );
      const reviews = { nodes: [...world.ownReviews(), approval] };
      const initial = thread('T_1', kind === 'edit' ? [question, original] : [question]);
      await poll([initial], { reviews });
      const response = comment('reply', world.author, 'Can you check this again?');
      const reply =
        kind === 'edit'
          ? { ...original, body: response.body, lastEditedAt: response.createdAt }
          : response;
      const closedAt = kind === 'post-closure reply' ? approval.submittedAt : response.createdAt;
      const closed = { state: 'CLOSED', reviews, closedAt };
      await poll([initial], closed);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
      world.answer([thread('T_1', [question, reply])], closed);
      await daemon.reviewPoller.read(sessionId);
      await status();
      const expected = kind === 'post-closure reply' ? 'done' : 'waiting';
      expect(step().state).toBe(expected);
      world.answer([thread('T_1', [question])], closed);
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe(expected);
    },
  );

  it.each([
    ['reply', 'after closure', 'waiting'],
    ['reply', 'after merge', 'waiting'],
    ['reply', 'with a delayed approval', 'waiting'],
    ['thread', 'after closure', 'waiting'],
    ['PR comment', 'after closure', 'waiting'],
    ['reply', 'while open', 'done'],
    ['reply', 'after settlement', 'done'],
    ['reply', 'after another approval', 'done'],
  ] as const)(
    'checks a missing %s before the first closed poll (%s)',
    async (missing, when, expected) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const question = asked();
      const approved = (id: string) =>
        world.ownReview(id, 'APPROVED', repo.head, comment(id, 'owner').createdAt);
      const reviews = { nodes: [...world.ownReviews(), approved('R_2')] };
      const initial = thread('T_1', [question]);
      await poll([initial], { reviews });
      const reply = comment('reply', world.author, 'Can you check this again?');
      if (missing === 'PR comment')
        await poll([initial], { reviews, comments: { totalCount: 1, nodes: [reply] } });
      else await poll([thread('T_1', [question, reply])], { reviews });
      expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);

      const remaining = missing === 'thread' ? [] : [initial];
      if (when === 'while open') await poll(remaining, { reviews });
      if (when === 'after settlement')
        await client.request('reviews.settle', { sessionId, id: 'T_1', settled: true });
      if (when === 'after another approval') reviews.nodes.push(approved('R_3'));
      const state = when === 'after merge' ? 'MERGED' : 'CLOSED';
      const closed = {
        ...closePullRequest(state),
        reviews,
        closedAt: comment('end', 'owner').createdAt,
      };
      const view = await poll(remaining, {
        ...closed,
        ...(when === 'with a delayed approval' && { reviews: { nodes: world.ownReviews() } }),
      });
      expect(view.host!.comments).toEqual([]);
      expect(view.hostThreads.flatMap((t) => t.comments.map((c) => c.id))).not.toContain(reply.id);
      await status();
      expect(step().state).toBe(expected);
      world.answer(remaining, closed);
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe(expected);
      if (state === 'MERGED') return;
      world.answer(remaining, { state: 'OPEN', reviews, closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      world.answer(remaining, { ...closed, closedAt: comment('again', 'owner').createdAt });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each(['delete reply', 'settle locally'])(
    'keeps the blocking inline concern at closure despite a later action (%s)',
    async (action) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const question = asked();
      const approval = world.ownReview(
        'R_2',
        'APPROVED',
        repo.head,
        comment('ok', 'owner').createdAt,
      );
      const reviews = { nodes: [...world.ownReviews(), approval] };
      const earlier = thread('T_1', [question]);
      await poll([earlier], { reviews });
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      const reply = comment('reply', world.author, 'Can you check this again?');
      const discussion = thread('T_1', [question, reply]);
      const closed = { state: 'CLOSED', reviews, closedAt: reply.createdAt };
      await poll([discussion], closed);
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(step().state).toBe('waiting');
      if (action === 'settle locally') {
        await client.request('reviews.settle', { sessionId, id: 'T_1', settled: true });
      }
      const live = action === 'delete reply' ? earlier : discussion;
      world.answer([live], closed);
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).concerns![0]?.group).toBe('settled');
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(step().state).toBe('waiting');
      world.answer([live], { state: 'OPEN', reviews, closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).concerns![0]?.group).toBe('settled');
      world.answer([live], {
        ...closed,
        closedAt: new Date(Date.parse(closed.closedAt) + 1000).toISOString(),
      });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each([true, false])(
    'waits for a fresh resolution when the owner changes a thread during the closing read (resolved %s)',
    async (resolved) => {
      const { client, daemon, repo, host } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const approval = () => daemon.projects.get(project.id).steps.at(-1)!;
      const earlier = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const question = asked();
      const followUp = world.ownReview('R_2', 'COMMENTED', repo.head, question.createdAt);
      const reviews = { nodes: [earlier, followUp] };
      const discussion = (settled: boolean) => ({
        ...thread('T_2', [question], settled ? 'owner' : null),
        reviewOf: { nodes: [{ pullRequestReview: { id: followUp.id } }] },
      });
      const other = thread('T_1', [comment('nit', 'owner')], 'owner');
      const before = [discussion(!resolved), other];
      await poll(before, { reviews });
      const fetch = host.fetchItems.bind(host);
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        await client.request('reviews.resolveThread', { sessionId, threadId: 'T_2', resolved });
        return read;
      });
      const closed = { state: 'CLOSED', reviews, closedAt: comment('end', 'owner').createdAt };
      await poll(before, closed);
      await status();
      expect(approval().state).toBe('waiting');
      expect(world.record().hostData.threadResolutionsAtClosure).toEqual({
        T_1: { resolved: true, resolvedBy: 'owner' },
      });
      world.answer([discussion(resolved), other], closed);
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(approval().state).toBe(resolved ? 'done' : 'waiting');
      expect(world.record().hostData.threadResolutionsAtClosure?.T_2?.resolved).toBe(resolved);
    },
  );

  it.each([
    ['CLOSED', 'before'],
    ['CLOSED', 'after'],
    ['CLOSED', 'locally before'],
    ['MERGED', 'before'],
    ['MERGED', 'after'],
  ] as const)(
    'keeps approval blocked when a thread on a %s PR is resolved %s the first closed poll',
    async (state, when) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const approval = () => daemon.projects.get(project.id).steps.at(-1)!;
      const now = Date.now();
      const earlier = world.ownReview(
        'R_1',
        'APPROVED',
        repo.head,
        new Date(now - 3000).toISOString(),
      );
      const question = { ...asked(), createdAt: new Date(now - 2000).toISOString() };
      const followUp = world.ownReview('R_2', 'COMMENTED', repo.head, question.createdAt);
      const reviews = { nodes: [earlier, followUp] };
      const discussion = {
        ...thread('T_2', [question]),
        reviewOf: { nodes: [{ pullRequestReview: { id: followUp.id } }] },
      };
      await poll([discussion], { reviews });
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      const closed = { ...closePullRequest(state), reviews, closedAt: question.createdAt };
      const resolved = { ...discussion, isResolved: true, resolvedBy: { login: 'owner' } };
      if (when === 'locally before')
        await client.request('reviews.resolveThread', {
          sessionId,
          threadId: 'T_2',
          resolved: true,
        });
      await poll([when === 'after' ? discussion : resolved], closed);
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(approval().state).toBe('waiting');
      world.answer([resolved], closed);
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).hostThreads[0]).toMatchObject({
        resolved: true,
        resolvedBy: 'owner',
      });
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(approval().state).toBe('waiting');
      if (state === 'MERGED') return;

      world.answer([resolved], { reviews, state: 'OPEN', closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      const reclosed = {
        ...closed,
        closedAt: new Date().toISOString(),
      };
      world.answer([resolved], reclosed);
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(approval().state).toBe('done');
      world.answer([discussion], reclosed);
      await daemon.reviewPoller.read(sessionId);
      expect((await world.view()).hostThreads[0]?.resolved).toBe(false);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(approval().state).toBe('done');
    },
  );

  it.each(['CLOSED', 'MERGED'])(
    'keeps the automatic approval on a newer commit when the PR is %s and a manual review is missing',
    async (state) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const reviews = { nodes: world.ownReviews() };
      await poll([], { reviews });
      await client.request('reviews.submit', {
        sessionId,
        event: 'request_changes',
        body: 'Keep empty rows.',
        head: repo.head,
        approveWhenSettled: true,
      });
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      await poll([], { headRefOid, reviews });
      world.setFollowing({ headAt: 0 });
      await poll([], { headRefOid, reviews });
      await assess({ outcome: 'approve', reason: 'Empty rows are present.' });
      await daemon.reviewApprover.run(sessionId);
      const automatic = world.ownReviews().at(-1)!;
      expect(automatic).toMatchObject({ state: 'APPROVED', commit: { oid: headRefOid } });
      const snapshot = { headRefOid, reviews: { nodes: [...reviews.nodes, automatic] } };
      await poll([], snapshot);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      await poll([], { ...snapshot, ...closePullRequest(state, headRefOid) });
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('done');
    },
  );

  it.each([
    ['head', 'available'],
    ['head', 'missing'],
    ['target', 'available'],
    ['target', 'missing'],
    ['base', 'missing'],
  ])(
    'never publishes approval of the old %s while fetching a new commit (%s)',
    async (what, fetch) => {
      const { client, daemon, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const updates = vi.spyOn(daemon.projects, 'request');
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const missing = '0123456789'.repeat(4);
      const moved =
        what === 'head'
          ? { headRefOid: fetch === 'available' ? repo.pushHead() : missing }
          : {
              baseRefName: what === 'target' ? 'develop' : 'main',
              baseRefOid: fetch === 'available' ? repo.baseTip : missing,
            };
      await poll([], { ...moved, reviews: { nodes: [approved] } });
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(await turn()).toBe(fetch === 'missing' ? 'verifying' : 'agent');
      expect(step().state).toBe('next');
      expect(updates.mock.calls.map(([, request]) => request)).not.toContainEqual(
        expect.objectContaining({ kind: 'reportStep', stepId: step().id, state: 'done' }),
      );
    },
  );

  it.each([
    ['approve', 'branch'],
    ['comment', 'head'],
    ['request_changes', 'tip'],
  ] as const)(
    'rejects %s without replies when the %s changes during the merge-base check',
    async (event, change) => {
      const { client, host, repo } = world.env;
      const sessionId = world.session.id;
      await poll([], { reviews: { nodes: [] } });
      await client.request('reviews.addDraft', {
        sessionId,
        path: 'changed.txt',
        fromLine: null,
        toLine: 2,
        body: 'Check this.',
        origin: 'you',
        head: repo.head,
      });
      const base = vi.mocked(mergeBase);
      const calculate = base.getMockImplementation()!;
      base.mockImplementationOnce(async (...args) => {
        const pr = host.reviewable.get('acme/widgets#1')!;
        if (change === 'branch') pr.baseRefName = 'develop';
        if (change === 'head') pr.headRefOid = repo.baseTip;
        if (change === 'tip') pr.baseRefOid = repo.mergeBase;
        return calculate(...args);
      });
      await expect(
        client.request('reviews.submit', {
          sessionId,
          head: repo.head,
          event,
          body: 'Check this.',
        }),
      ).rejects.toMatchObject({ code: 'outdated' });
      expect(host.submitted).toEqual([]);
      expect((await world.view()).comments).toMatchObject([{ state: 'draft' }]);
      expect(world.record().reviewedHead).toBeNull();
    },
  );

  it('refreshes the pins after a live retarget and preserves the draft for retry', async () => {
    const { client, host, repo } = world.env;
    const sessionId = world.session.id;
    await poll([], { reviews: { nodes: [] } });
    await client.request('reviews.addDraft', {
      sessionId,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: 'Check this.',
      origin: 'you',
      head: repo.head,
    });
    const submit = (baseRefName: string) =>
      client.request('reviews.submit', {
        sessionId,
        head: repo.head,
        base: repo.mergeBase,
        baseRefName,
        event: 'comment',
        body: '',
      });
    world.answer([], { baseRefName: 'develop', reviews: { nodes: [] } });
    await expect(submit('main')).rejects.toMatchObject({ code: 'outdated' });
    expect(host.submitted).toHaveLength(0);
    expect(await world.view()).toMatchObject({
      pullRequest: { baseRefName: 'develop' },
      comments: [{ state: 'draft', body: 'Check this.' }],
    });
    await expect(submit('develop')).resolves.toMatchObject({ submitted: 1 });
    expect(host.submitted).toHaveLength(1);
  });

  it('sends only replies from an older merge base after a retarget', async () => {
    const { client, repo, host } = world.env;
    const sessionId = world.session.id;
    const threads = [thread('T_1', [asked()])];
    const reviews = { nodes: [] };
    const before = await poll(threads, { reviews });
    await client.request('reviews.addDraft', {
      sessionId,
      replyTo: 'T_1',
      body: 'Thanks for checking.',
      origin: 'you',
    });
    const after = await poll(threads, { reviews, baseRefName: 'develop', baseRefOid: repo.head });
    expect(after.base).not.toBe(before.base);
    const submit = (body: string) =>
      client.request('reviews.submit', {
        sessionId,
        event: 'comment',
        body,
        head: before.head,
        base: before.base,
        baseRefName: before.pullRequest.baseRefName,
      });
    await expect(submit('A review of the old diff.')).rejects.toMatchObject({ code: 'outdated' });
    expect(host.submitted).toHaveLength(0);
    await expect(submit('')).resolves.toMatchObject({ submitted: 1, reviewId: null });
    expect(host.submitted[0]?.replies).toEqual([{ threadId: 'T_1', body: 'Thanks for checking.' }]);
    expect(world.record().reviewedHead).toBeNull();
  });

  it('keeps approval open when the owner only replies after a retarget', async () => {
    const { client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approved] };
    const threads = [thread('T_1', [asked()], 'owner')];
    await poll(threads, { reviews });
    const moved = { baseRefName: 'develop', reviews };
    await poll(threads, moved);
    await client.request('reviews.addDraft', {
      sessionId,
      replyTo: 'T_1',
      body: 'Thanks for checking.',
      origin: 'you',
    });
    const result = await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body: '',
      head: repo.head,
    });
    expect(result.reviewId).toBeNull();
    const reply = world.ownReviews().at(-1)!;
    await poll(threads, {
      ...moved,
      reviews: { nodes: [approved, reply] },
      state: 'CLOSED',
      closedAt: new Date().toISOString(),
    });
    expect((await phases()).flat()).not.toContain('Approve the pull request');
  });

  it.each(['before', 'after'])(
    'checks an unread edit made %s approval to an earlier review',
    async (when) => {
      await report();
      const { repo } = world.env;
      const at = Date.now();
      const older = world.ownReview(
        'R_1',
        'COMMENTED',
        repo.head,
        new Date(at - 3000).toISOString(),
      );
      const approved = world.ownReview(
        'R_2',
        'APPROVED',
        repo.head,
        new Date(at - 1000).toISOString(),
      );
      await poll([], { reviews: { nodes: [approved] } });
      const edit = {
        ...older,
        body: 'Please fix empty exports.',
        lastEditedAt: new Date(when === 'before' ? at - 2000 : at).toISOString(),
      };
      await poll([], {
        reviews: { nodes: [edit, approved] },
        ...closePullRequest('MERGED'),
      });
      expect((await phases()).flat().includes('Approve the pull request')).toBe(when === 'before');
    },
  );

  it.each(['baseTip', 'mergeBase'] as const)(
    'checks a local target once per ordinary poll and still updates the review (%s)',
    async (target) => {
      const { repo, daemon } = world.env;
      const question = asked();
      const baseRefOid = repo[target];
      await poll([thread('T_1', [question])], { baseRefOid });
      const fetch = vi.mocked(fetchCommits).mockClear();
      const base = vi.mocked(mergeBase).mockClear();
      world.answer([thread('T_1', [question])], { baseRefOid, title: 'Handle empty rows' });
      await daemon.reviewPoller.poll();
      expect(world.record().title).toBe('Handle empty rows');
      expect(
        base.mock.calls.filter(([, head, tip]) => head === repo.head && tip === baseRefOid),
      ).toHaveLength(1);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('keeps the first closure target when both reads started on an open PR', async () => {
    const { repo, host, daemon } = world.env;
    await report();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approved] };
    await poll([], { reviews });
    const gates: Array<() => void> = [];
    const fetch = host.fetchItems.bind(host);
    host.fetchItems = async (refs) => {
      await new Promise<void>((resolve) => gates.push(resolve));
      return fetch(refs);
    };
    const earlier = daemon.reviewPoller.poll();
    const later = daemon.reviewPoller.read(world.session.id);
    await waitFor(() => gates.length === 2);
    const closed = { state: 'CLOSED', closedAt: new Date().toISOString(), reviews };
    world.answer([], closed);
    gates[0]!();
    await earlier;
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    world.answer([], { ...closed, baseRefOid: repo.head });
    gates[1]!();
    await later;
    expect(world.record().hostData.baseAtClosure?.tip).toBe(repo.baseTip);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it.each(['head', 'base'])(
    'waits for verification on startup if the closed PR has no stored %s',
    async (missing) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      await poll([], {
        state: 'CLOSED',
        closedAt: new Date().toISOString(),
        reviews: { nodes: [approved] },
      });
      await status();
      expect(step().state).toBe('done');
      const { hostData } = world.record();
      if (missing === 'base') delete hostData.baseAtClosure;
      else {
        delete hostData.baseAtClosure!.head;
        delete hostData.headRefOid;
      }
      daemon.store.updateReview(sessionId, { hostData });
      daemon.reviewSessions.reviewChanged(sessionId, daemon.projects);
      expect(step().state).toBe('waiting');
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each(['confirmed', 'late approval', 'retry'])(
    'keeps the original target until the PR reopens (%s)',
    async (when) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [approved] };
      const first = { nodes: when === 'late approval' ? [] : [approved] };
      await poll([], { reviews: first });
      const { git, fork } = repo;
      const tip =
        when === 'retry'
          ? git(
              fork,
              'commit-tree',
              `${repo.mergeBase}^{tree}`,
              '-p',
              repo.mergeBase,
              '-m',
              'Target',
            )
          : repo.baseTip;
      const closed = { state: 'CLOSED', closedAt: new Date().toISOString() };
      await poll([], { ...closed, reviews: first, baseRefOid: tip });
      await status();
      expect(step().state).toBe(when === 'confirmed' ? 'done' : 'waiting');
      if (when === 'retry') git(fork, 'push', '-q', 'origin', `${tip}:refs/heads/then`);
      const moved = { reviews, baseRefOid: repo.head };
      world.answer([], { ...closed, ...moved });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
      world.answer([], { ...moved, state: 'OPEN', closedAt: null });
      await daemon.reviewPoller.read(sessionId);
      await poll([], { ...moved, state: 'CLOSED', closedAt: new Date().toISOString() });
      await status();
      expect(step().state).toBe('waiting');
    },
  );

  it.each([
    ['CLOSED', false],
    ['MERGED', false],
    ['CLOSED', true],
    ['MERGED', true],
  ] as const)(
    'blocks approval for an unchecked push when the PR is %s (push seen earlier: %s)',
    async (state, seenEarlier) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const approval = () => daemon.projects.get(project.id).steps.at(-1)!;
      const earlier = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [earlier] };
      await poll([], { reviews });
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      const snapshot = { reviews, headRefOid, reviewDecision: 'APPROVED' };
      if (seenEarlier) {
        await poll([], snapshot);
        expect(await phases()).toContainEqual(['Review changes', 'doing']);
      }
      const closed = { ...snapshot, ...closePullRequest(state, headRefOid) };
      await poll([], closed);
      await report();
      expect(approval().state).toBe('waiting');
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      const later = world.ownReview('R_2', 'APPROVED', headRefOid, closed.closedAt);
      world.answer([], {
        ...closed,
        reviews: { nodes: [earlier, later] },
        reviewDecision: 'REVIEW_REQUIRED',
        baseRef: { branchProtectionRule: { requireLastPushApproval: true } },
      });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(approval().state).toBe('done');
    },
  );

  it.each([
    ['branch', 'CLOSED', false],
    ['branch', 'MERGED', true],
    ['base', 'CLOSED', false],
    ['base', 'CLOSED', true],
  ] as const)(
    'checks the current %s before accepting an assessment on a %s PR (seen earlier: %s)',
    async (change, state, seenEarlier) => {
      const { client, daemon, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const earlier = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [earlier] };
      await poll([], { reviews });
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      const snapshot = { reviews, headRefOid, reviewDecision: 'APPROVED' };
      await poll([], snapshot);
      world.setFollowing({ headAt: 0 });
      await poll([], snapshot);
      await assess({ outcome: 'approve', reason: 'The new commit looks good.' });
      const moved = change === 'branch' ? { baseRefName: 'develop' } : { baseRefOid: repo.head };
      if (seenEarlier) await poll([], { ...snapshot, ...moved });
      await poll([], { ...snapshot, ...moved, ...closePullRequest(state, headRefOid) });
      expect((await phases()).flat()).not.toContain('Approve the pull request');
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('waiting');
    },
  );

  it.each([false, true])(
    'checks the new target even with approval on the same head (reassessed: %s)',
    async (reassessed) => {
      const { repo } = world.env;
      await report();
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [approved] };
      await poll([], { reviews });
      const moved = { reviews, baseRefName: 'develop' };
      await poll([], moved);
      if (reassessed)
        await assess({ outcome: 'approve', reason: 'The change also works on develop.' });
      await poll([], { ...moved, state: 'CLOSED', closedAt: new Date().toISOString() });
      expect((await phases()).some(([title]) => title === 'Approve the pull request')).toBe(
        reassessed,
      );
    },
  );

  it('keeps a valid approval on closure after the agent checked the newer push', async () => {
    await report();
    const earlier = world.ownReview(
      'R_1',
      'APPROVED',
      world.env.repo.head,
      new Date().toISOString(),
    );
    const reviews = { nodes: [earlier] };
    await poll([], { reviews });
    const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
    const snapshot = { reviews, headRefOid, reviewDecision: 'APPROVED' };
    await poll([], snapshot);
    world.setFollowing({ headAt: 0 });
    await poll([], snapshot);
    await assess({ outcome: 'approve', reason: 'The new commit looks good.' });
    await poll([], { ...snapshot, ...closePullRequest('MERGED', headRefOid) });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it('returns to waiting for the author when the editor stops reporting typing', async () => {
    await report();
    await poll([]);
    await world.env.client.request('reviews.setWriting', {
      sessionId: world.session.id,
      editor: 'first',
      writing: true,
    });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 60_000);
    try {
      await poll([]);
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps approval open when the host never confirmed it', async () => {
    const { client, daemon, host } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
    host.submitFail = new Error(MAY_HAVE_PUBLISHED_TEXT);
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    await daemon.reviewApprover.run(sessionId);
    await report();
    expect((await phases()).at(-1)).toEqual(['Approve the pull request', 'doing']);
  });

  it.each(['MERGED', 'CLOSED'])(
    'ends without claiming approval when the PR is %s',
    async (state) => {
      await report();
      await poll([], { state, closedAt: new Date().toISOString() });
      const shown = await phases();
      expect(shown.at(-1)).toEqual([`Pull request ${state.toLowerCase()}`, 'done']);
      expect(shown.every(([, state]) => state === 'done')).toBe(true);
      expect(shown.flat()).not.toContain('Approve the pull request');
    },
  );

  it.each(['CLOSED', 'MERGED'])(
    'does not confirm a missing approval just because the PR is %s',
    async (state) => {
      await report();
      const { client, repo } = world.env;
      const reviews = { nodes: world.ownReviews() };
      await poll([], { reviews });
      await client.request('reviews.submit', {
        sessionId: world.session.id,
        event: 'approve',
        body: '',
        head: repo.head,
      });
      expect(await phases()).toContainEqual(['Approve the pull request', 'doing']);
      await poll([], { ...closePullRequest(state), reviews });
      const shown = await phases();
      expect(shown.at(-1)).toEqual([`Pull request ${state.toLowerCase()}`, 'done']);
      expect(shown.flat()).not.toContain('Approve the pull request');
    },
  );

  it('waits for the host target before asking to restart a stopped agent', async () => {
    await report();
    await poll([]);
    await world.env.client.request('sessions.stop', { sessionId: world.session.id });
    const target = { baseRefName: 'develop' };
    await poll([], { ...target, baseRefOid: 'c'.repeat(40) });
    expect(await turn()).toBe('verifying');
    expect((await status()).phases[2]).toMatchObject({
      state: 'doing',
      note: 'Waiting to verify the pull request target.',
    });
    await poll([], target);
    expect(await turn()).toBe('stopped');
    expect((await status()).phases[2]!.note).toBe('Restart the agent to check the changes.');
  });

  it.each(['idle', 'waiting'] as const)(
    'shows target verification before approval advice when the session is %s',
    async (state) => {
      const { client, daemon } = world.env;
      const sessionId = world.session.id;
      const shown = async () =>
        (await client.request('sessions.list', {})).find(({ id }) => id === sessionId)!;
      await report();
      await poll([]);
      await assess({ outcome: 'approve', reason: 'The export is correct.' });
      daemon.store.updateSession(sessionId, { state });
      expect(await shown()).toMatchObject({ state: 'needs_you', attention: 'Ready to approve' });

      await poll([], { baseRefName: 'develop', baseRefOid: null });
      expect(await shown()).toMatchObject({ state, review: { turn: 'verifying' } });
      expect((await status()).phases[2]?.note).toBe('Waiting to verify the pull request target.');
      await poll([]);
      expect(await shown()).toMatchObject({ state: 'needs_you', attention: 'Ready to approve' });
    },
  );

  const hook = (event: string, payload: Record<string, unknown> = {}) =>
    world.env.client.request('hooks.event', {
      agent: 'claude',
      event,
      payload: { session_id: 'agent-1', cwd: world.session.cwd, ...payload },
      ancestors: [],
      configDir: null,
      sessionEnv: world.session.id,
      at: Date.now(),
    });

  it('hands back an idle first review without a report only after the agent takes the prompt', async () => {
    const sessionId = world.session.id;
    const overview = () => world.env.client.request('overview.get', { sessionId });
    await hook('SessionStart');
    expect((await overview()).reviewPhases?.[0]?.state).toBe('doing');
    await hook('UserPromptSubmit', { prompt: 'Review the export.' });
    await hook('Stop', { stop_hook_active: true });
    const waiting = {
      title: 'Review the pull request',
      state: 'waiting',
      note: 'Ask the agent to finish the review briefing.',
    };
    const idle = await overview();
    expect(idle.session.state).toBe('idle');
    expect(idle.status).toBeNull();
    expect(idle.reviewPhases?.[0]).toMatchObject(waiting);
    expect((await read()).phases[0]).toMatchObject(waiting);
    await hook('UserPromptSubmit', { prompt: 'Finish the briefing.' });
    expect((await overview()).reviewPhases?.[0]?.state).toBe('doing');
  });

  it.each(['first', 'follow-up', 'verifying'])(
    'updates the %s review phase when tool questions and permission prompts open and clear',
    async (round) => {
      const { client } = world.env;
      await hook('SessionStart');
      await hook('UserPromptSubmit', { prompt: 'Review the export.' });
      await report();
      if (round === 'follow-up') {
        const config = await client.request('config.get', {});
        config.reviews.notifications.enabled = false;
        await client.request('config.set', { config });
        await poll([]);
        await poll([], { headRefOid: world.push({ 'added.txt': 'one\n' }) });
      }
      if (round === 'verifying') {
        await poll([], { baseRefOid: null });
        expect(await turn()).toBe('verifying');
      }
      const title = round === 'first' ? 'Review the pull request' : 'Review changes';
      const phase = async () => (await status()).phases.find((entry) => entry.title === title);
      expect((await phase())?.state).toBe('doing');
      const question = {
        tool_name: 'AskUserQuestion',
        tool_use_id: 'ask',
        tool_input: { questions: [{ question: 'Review the old exporter too?' }] },
      };
      const permission = {
        tool_name: 'Bash',
        tool_use_id: 'test',
        tool_input: { command: 'make test' },
      };
      await hook('PreToolUse', question);
      expect(await phase()).toMatchObject({
        state: 'waiting',
        note: 'Answer the agent’s question.',
      });
      expect(await turn()).toBeUndefined();
      await hook('PostToolUse', question);
      expect((await phase())?.state).toBe('doing');
      await hook('PermissionRequest', permission);
      expect(await phase()).toMatchObject({
        state: 'waiting',
        note: 'Respond to the agent’s permission request.',
      });
      expect(await turn()).toBeUndefined();
      await hook('PostToolUse', permission);
      expect((await phase())?.state).toBe('doing');
      if (round === 'follow-up') expect(await turn()).toBe('agent');
      if (round === 'verifying') expect(await turn()).toBe('verifying');
    },
  );

  it('waits for a terminal question during a follow-up review until the owner answers', async () => {
    const { daemon } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    await poll([], { headRefOid: world.push({ 'added.txt': 'one\n' }) });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    daemon.store.updateSession(sessionId, {
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Check the old exporter too?',
    });
    daemon.reviewSessions.turnEnded(sessionId, false);
    expect((await status()).phases[2]).toMatchObject({
      title: 'Review changes',
      state: 'waiting',
      note: 'Answer the agent’s question.',
    });
    expect(await turn()).toBeUndefined();
    daemon.store.updateSession(sessionId, {
      state: 'working',
      attentionKind: null,
      attention: null,
    });
    daemon.reviewSessions.promptStarted(sessionId, 'Yes.');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    expect(await turn()).toBe('agent');
  });

  it('distinguishes a first briefing in progress, an idle handoff and a stopped agent', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    expect(world.record().following.permission).toBeNull();
    daemon.store.updateSession(sessionId, { state: 'working' });
    await report();
    expect((await phases())[0]).toEqual(['Review the pull request', 'doing']);
    daemon.store.updateSession(sessionId, {
      state: 'needs_you',
      attentionKind: 'question',
      attention: 'Check the old exporter too?',
    });
    daemon.reviewSessions.turnEnded(sessionId, false);
    expect((await status()).phases[0]).toMatchObject({
      state: 'waiting',
      note: 'Answer the agent’s question.',
    });
    daemon.store.updateSession(sessionId, { state: 'idle', attentionKind: null, attention: null });
    daemon.reviewSessions.turnEnded(sessionId, false);
    expect((await status()).phases[0]).toMatchObject({
      state: 'waiting',
      note: 'Submit your review first.',
    });
    await client.request('sessions.stop', { sessionId });
    expect((await status()).phases[0]).toMatchObject({
      state: 'waiting',
      note: 'Restart the agent to review the pull request.',
    });
  });

  it('keeps the previous project link when a replacement is refused', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const step = () => daemon.projects.get(project.id).steps[0]!;
    const result = await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
      summary: 'Export changes.',
      phases: [{ title: 'Review the pull request', state: 'doing', step_id: 'missing' }],
    });
    expect(result).toContain('no step missing');
    expect((await status()).phases[0]!.stepId).toBe(step().id);
    await poll([]);
    await status();
    expect(step().state).toBe('done');
  });

  it.each(['assign', 'remove'] as const)(
    'drops a link when the review loses a step (%s)',
    async (kind) => {
      const { daemon, client } = world.env;
      const sessionId = world.session.id;
      const other = sessionRecord({ id: 'other', cwd: world.env.repo.dir });
      daemon.store.insertSession(other);
      const projectId = (await client.request('projects.create', { name: 'Export' })).id;
      await client.request('projects.addSession', { sessionId, projectId });
      await client.request('projects.addSession', { sessionId: other.id, projectId });
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Check changes', after: null, sessionId: null }],
      });
      const step = () => daemon.projects.get(projectId).steps[0]!;
      const stepId = step().id;
      await report();
      const title = 'Review the pull request';
      await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
        summary: 'Export changes.',
        phases: [{ title, state: 'doing', step_id: stepId }],
      });
      expect((await status()).phases[0]!.stepId).toBe(stepId);
      await client.request('projects.changePlan', {
        projectId,
        sessionId,
        changes: [kind === 'assign' ? { kind, stepId, sessionId: other.id } : { kind, stepId }],
      });
      expect((await status()).phases[0]!.stepId).toBeUndefined();
      expect((await read()).phases[0].step_id).toBeUndefined();
      if (kind === 'assign') expect(step().sessionId).toBe(other.id);
      else expect(step()).toBeUndefined();
    },
  );

  it('links an earlier item by title and keeps the link after another report', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    const projectId = (await client.request('projects.create', { name: 'Export' })).id;
    await client.request('projects.addSession', { sessionId, projectId });
    await client.request('projects.changePlan', {
      projectId,
      changes: [{ kind: 'add', title: 'Check changes', after: null, sessionId: null }],
    });
    const step = () => daemon.projects.get(projectId).steps[0]!;
    const item = { title: 'Check retries', state: 'waiting' as const };
    const phase = { title: 'Old review', state: 'doing' as const, items: [item] };
    daemon.store.setStatus(sessionId, 'Export changes.', [phase], null);
    await report();
    const earlier = (await read()).phases.at(-1);
    earlier.items[0].step_id = step().id;
    await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
      summary: 'Export changes.',
      phases: [earlier],
    });
    expect(step()).toMatchObject({ sessionId, state: 'waiting' });
    earlier.items[0].step_id = 'missing';
    const refused = await daemon.mcp.call(
      { sessionEnv: sessionId, parentPid: 0 },
      'report_status',
      {
        summary: 'Export changes.',
        phases: [earlier],
      },
    );
    expect(refused).toContain('no step missing');
    await report();
    expect((await status()).phases.at(-1)?.items).toEqual([{ ...item, stepId: step().id }]);
  });

  it('resumes only unfinished decisions and items after a pull request reopens', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    const previous = [
      { title: 'Keep retries?', state: 'waiting' as const },
      { title: 'Keep the fallback?', state: 'done' as const },
      { title: 'Review notes', state: 'doing' as const },
    ];
    daemon.store.setStatus(sessionId, 'Export changes.', previous, null);
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const steps = () => daemon.projects.get(project.id).steps;
    const items = [
      { title: 'Check timeout', state: 'doing' as const, stepId: steps()[2]!.id },
      { title: 'Check recovery', state: 'done' as const },
    ];
    const [first, second] = (await status()).phases;
    daemon.store.setStatus(
      sessionId,
      'Export changes.',
      [first!, second!, { ...previous[2]!, items }],
      null,
    );
    await report();
    const reviews = { nodes: [] };
    await poll([], { state: 'CLOSED', closedAt: new Date().toISOString(), reviews });
    await report();
    expect(steps().map(({ state }) => state)).toEqual(['done', 'done', 'done']);
    world.answer([], { state: 'OPEN', closedAt: null, reviews });
    await daemon.reviewPoller.read(sessionId);
    await report();
    expect(steps().map(({ state }) => state)).toEqual(['waiting', 'done', 'doing']);
    expect((await status()).phases.at(-1)?.items).toEqual(items);
  });

  it('reopens only unanswered decisions after the agent resubmits a closed PR status', async () => {
    const { daemon, client } = world.env;
    const sessionId = world.session.id;
    const decision = { title: 'Keep retries?', state: 'waiting' as const };
    const unanswered = { title: 'Limit retries?', state: 'waiting' as const };
    const items = ['Allow empty rows?', 'Keep the fallback?'].map((title) => ({
      title,
      state: 'waiting' as const,
    }));
    const title = 'Export options';
    const summary = 'Export changes.';
    daemon.store.setStatus(
      sessionId,
      summary,
      [decision, unanswered, { title, state: 'waiting', items }],
      null,
    );
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const reviews = { nodes: [] };
    await poll([], { ...closePullRequest('CLOSED'), reviews });
    expect(await phases()).toContainEqual([decision.title, 'done']);
    const caller = { sessionEnv: sessionId, parentPid: 0 };
    await daemon.mcp.call(caller, 'read_project', {});
    const { phases: shown } = await read();
    await daemon.mcp.call(caller, 'report_status', { summary, phases: shown });
    const { phases: echoed } = await read();
    expect(echoed.slice(-3)).toMatchObject([
      decision,
      unanswered,
      { title, state: 'waiting', items },
    ]);
    echoed.at(-3).state = 'done';
    echoed.at(-1).items[0].state = 'done';
    await daemon.mcp.call(caller, 'report_status', { summary, phases: echoed });
    await report();
    expect(await phases()).toContainEqual([unanswered.title, 'done']);
    world.answer([], { state: 'OPEN', closedAt: null, reviews });
    await daemon.reviewPoller.read(sessionId);
    const current = (await status()).phases;
    expect(current.find((phase) => phase.title === decision.title)?.state).toBe('done');
    expect(current).toContainEqual(expect.objectContaining(unanswered));
    expect(current.find((phase) => phase.title === title)?.items).toEqual([
      { ...items[0], state: 'done' },
      items[1],
    ]);
    expect(daemon.projects.get(project.id).steps.map(({ state }) => state)).toEqual([
      'done',
      'waiting',
      'waiting',
    ]);
  });

  it('resumes only unfinished linked items when an approved PR reopens with changes', async () => {
    const { daemon, client, repo } = world.env;
    const sessionId = world.session.id;
    const items = [
      { title: 'Review the export', state: 'doing' as const },
      { title: 'Check the old format', state: 'done' as const },
    ];
    daemon.store.setStatus(sessionId, 'Export changes.', items, null);
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const steps = () => daemon.projects.get(project.id).steps;
    const linked = steps().map(({ title, state, id }) => ({ title, state, stepId: id }));
    daemon.store.setStatus(
      sessionId,
      'Export changes.',
      [{ title: 'Review notes', state: 'doing', items: linked }],
      null,
    );
    const states = () => steps().map(({ state }) => state);
    await report();
    expect(states()).toEqual(['doing', 'done']);
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approved] };
    await poll([], { reviews });
    await status();
    expect(states()).toEqual(['done', 'done']);
    const { summary, phases: shown } = await read();
    await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
      summary,
      phases: shown,
    });
    await poll([], { ...closePullRequest('CLOSED'), reviews });
    await report();
    world.answer([], { state: 'OPEN', closedAt: null, reviews, headRefOid: repo.pushHead() });
    await daemon.reviewPoller.read(sessionId);
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    expect(states()).toEqual(['doing', 'done']);
  });

  it('assesses a fix requested only in the body of a manual self-review', async () => {
    const { daemon, client, repo } = world.env;
    const sessionId = world.session.id;
    daemon.store.updateReview(sessionId, { isOwn: true, author: 'owner' });
    await report();
    await poll([], { reviews: { nodes: [] } });
    const body = 'Keep empty rows.';
    const { reviewId } = await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body,
      head: repo.head,
    });
    const submitted = { ...world.ownReviews().at(-1)!, body };
    const unrelated = { ...world.ownReviews()[0]!, state: 'COMMENTED', body: 'Author update.' };
    const reviews = { nodes: [unrelated, submitted] };
    await poll([], { reviews });
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    expect(world.sends().at(-1)).toContain(body);
    const point = {
      text: body,
      quote: body,
      decision: 'waiting' as const,
      author_asks: false,
      answers: [],
      commits: [],
    };
    await assess({ comments: [{ id: reviewId!, points: [point] }] });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    const id = (await world.view()).concerns![0]!.id;
    await client.request('reviews.settle', { sessionId, id, settled: true });
    await poll([], { reviews });
    await assess({ outcome: 'approve', reason: 'Empty rows are present.' });
    expect(await phases()).toContainEqual(['Review changes', 'done']);
  });

  it('reopens a thread when the author edits a matched review body at closure', async () => {
    await report();
    const threads = [thread('T_1', [asked()])];
    const at = comment('a', world.author).createdAt;
    const answer = {
      ...world.ownReview('answer', 'COMMENTED', world.env.repo.head, at),
      author: { login: world.author, __typename: 'User' },
      viewerDidAuthor: false,
      body: 'This will work.',
    };
    const earlier = world.ownReviews();
    await poll(threads, { reviews: { nodes: [...earlier, answer] } });
    await assess({
      concerns: [decide('T_1', { decision: 'ask_owner', answers: ['answer'] })],
      outcome: 'ask_owner',
    });
    const after = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
    const approved = world.ownReview('R_2', 'APPROVED', world.env.repo.head, after(500));
    await poll(threads, { reviews: { nodes: [...earlier, answer, approved] } });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    const edit = { ...answer, body: 'There is a problem.', lastEditedAt: after(900) };
    const view = await poll(threads, {
      reviews: { nodes: [...earlier, edit, approved] },
      state: 'CLOSED',
      closedAt: after(1000),
    });
    expect(view.concerns![0]!.group).not.toBe('settled');
    expect((await phases()).flat()).not.toContain('Approve the pull request');
  });

  it.each(['phase', 'item'])(
    'keeps a migrated approval %s settled when the first read was closed',
    async (where) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      const title = 'Approve the pull request';
      const note = 'Check the release notes.';
      daemon.store.setStatus(sessionId, 'Export changes.', [{ title, state: 'waiting' }], null);
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps[0]!;
      const approval = { title, note, state: 'waiting' as const, stepId: step().id };
      const separate = { title: 'Choose a name', state: 'waiting' as const };
      daemon.store.setStatus(
        sessionId,
        'Export changes.',
        [
          where === 'phase' ? approval : { title: 'Notes', state: 'doing', items: [approval] },
          separate,
        ],
        null,
      );
      await poll([], { ...closePullRequest('CLOSED'), reviews: { nodes: [] } });
      await report();
      expect(step().state).toBe('waiting');
      const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      world.answer([], { state: 'OPEN', closedAt: null, reviews: { nodes: [approved] } });
      await daemon.reviewPoller.read(sessionId);
      const current = (await status()).phases;
      expect(step().state).toBe('done');
      expect(current).toContainEqual(expect.objectContaining(separate));
      const notes = current.flatMap((phase) => [phase, ...(phase.items ?? [])]);
      expect(notes.find((entry) => entry.note === note)?.state).toBe('done');
    },
  );

  it('reopens a separate historical approval item on a new push', async () => {
    const { daemon, client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const steps = () => daemon.projects.get(project.id).steps;
    const title = 'Approve the pull request';
    const old = steps()[0]!.id;
    const current = (await status()).phases;
    delete current[0]!.stepId;
    daemon.store.setStatus(
      sessionId,
      'Export changes.',
      [
        ...current,
        {
          title: 'Review notes',
          state: 'doing',
          items: [
            { title, state: 'waiting', stepId: old },
            { title: 'Publish notes', state: 'done' },
          ],
        },
      ],
      null,
    );
    await report();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approved] };
    await poll([], { reviews });
    await report();
    expect(steps()[0]!.state).toBe('done');
    await poll([], { reviews, headRefOid: repo.pushHead() });
    const notes = (await status()).phases.find((phase) => phase.title === 'Review notes');
    expect(steps().at(-1)!.state).toBe('next');
    expect(steps()[0]!.state).toBe('next');
    expect(notes?.items?.map(({ state }) => state)).toEqual(['next', 'done']);
  });

  it('keeps a handled review body settled when an upgrade adds the edit time', async () => {
    const { repo } = world.env;
    await report();
    const approved = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const at = comment('a', world.author).createdAt;
    const answer = {
      ...world.ownReview('answer', 'COMMENTED', repo.head, at),
      author: { login: world.author, __typename: 'User' },
      viewerDidAuthor: false,
      body: 'Does this handle empty rows?',
    };
    const readAnswer = (body: string, lastEditedAt?: string) =>
      poll([], { reviews: { nodes: [approved, { ...answer, body, lastEditedAt }] } });
    await readAnswer(answer.body);
    await assess({ outcome: 'approve', reason: 'Empty rows work.' });
    expect(await turn()).toBe('approved');
    const messages = world.sends().length;
    const after = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
    await readAnswer(answer.body, after(100));
    expect(world.sends()).toHaveLength(messages);
    const forOwner = () => commentsForOwner(world.record(), { agentRuns: false, now: Date.now() });
    expect(forOwner()).toEqual([]);
    expect(await turn()).toBe('approved');
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    await readAnswer('What about empty files?', after(200));
    expect(world.sends()).toHaveLength(messages + 1);
    expect(forOwner()).toMatchObject([{ body: 'What about empty files?' }]);
    expect(await turn()).toBe('agent');
  });

  it('assesses an author review edited after approval before the first poll', async () => {
    const { repo } = world.env;
    await report();
    const at = Date.now();
    const earlier = new Date(at - 2000).toISOString();
    const answer = {
      ...world.ownReview('answer', 'COMMENTED', repo.head, earlier),
      author: { login: world.author, __typename: 'User' },
      viewerDidAuthor: false,
      body: 'Does this handle empty rows?',
      lastEditedAt: new Date(at).toISOString(),
    };
    const approved = world.ownReview(
      'R_1',
      'APPROVED',
      repo.head,
      new Date(at - 1000).toISOString(),
    );
    const reviews = { nodes: [answer, approved] };
    await poll([], { reviews });
    expect(await turn()).toBe('agent');
    expect(world.sends().at(-1)).toContain(answer.body);
    await assess({ outcome: 'approve', reason: 'Empty rows work.' });
    await poll([], { reviews, state: 'CLOSED', closedAt: new Date().toISOString() });
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it.each(['retarget', 'closure', 'reopen', 'restore target'])(
    'keeps review edits responsive during a slow target fetch (%s)',
    async (change) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      const retarget = change === 'retarget' || change === 'restore target';
      const approve = (baseRefName: string) =>
        client.request('reviews.submit', {
          sessionId,
          head: repo.head,
          base: repo.mergeBase,
          baseRefName,
          event: 'approve',
          body: '',
        });
      await poll([], { reviews: retarget ? reviews : { nodes: [] } });
      await status();
      if (retarget) expect(step().state).toBe('done');
      const fetch = vi.mocked(fetchCommits).mockClear();
      const gate = Promise.withResolvers<void>();
      fetch.mockImplementationOnce(async () => {
        await gate.promise;
        return true;
      });
      const changed = retarget
        ? { baseRefName: 'develop' }
        : { state: 'CLOSED', closedAt: new Date().toISOString() };
      world.answer([], { ...changed, reviews });
      const reading = daemon.reviewPoller.poll();
      try {
        await waitFor(() => fetch.mock.calls.length > 0);
        let ran = false;
        const edit = daemon.reviewSessions.inTurn(sessionId, async () => {
          ran = true;
        });
        await status();
        expect(ran).toBe(true);
        await edit;
        if (retarget) expect(step().state).toBe('next');
        if (change === 'retarget') {
          await expect(approve('main')).rejects.toMatchObject({ code: 'outdated' });
          expect(world.env.host.submitted).toEqual([]);
        }
        if (change === 'reopen') {
          world.answer([], { reviews: { nodes: [] } });
          await daemon.reviewPoller.read(sessionId);
        } else if (change === 'restore target') {
          world.answer([], { reviews });
          await daemon.reviewPoller.read(sessionId);
        }
      } finally {
        gate.resolve();
        await reading;
      }
      await status();
      if (change === 'reopen') {
        expect(world.record().state).toBe('open');
        expect(world.record().hostData.baseAtClosure).toBeUndefined();
      } else if (change === 'restore target') {
        expect(world.record().baseRefName).toBe('main');
      } else expect(fetch).toHaveBeenCalledTimes(1);
      expect(step().state).toBe(
        change === 'closure' || change === 'restore target' ? 'done' : 'next',
      );
      if (change === 'retarget') {
        const { reviewId } = await approve('develop');
        expect(world.record().following.approvedDiff).toEqual({
          reviewId,
          head: repo.head,
          base: repo.mergeBase,
          baseRefName: 'develop',
        });
      }
    },
  );

  it('keeps standalone questions open across approval and reopening', async () => {
    const { daemon, repo } = world.env;
    const id = world.session.id;
    const title = 'Compatibility';
    const items = ['Keep the fallback?', 'Allow empty rows?'].map((title) => ({
      title,
      state: 'waiting' as const,
    }));
    daemon.store.setStatus(id, 'Export changes.', [{ title, state: 'waiting', items }], null);
    const states = async () =>
      (await status()).phases
        .find((phase) => phase.title === title)!
        .items!.map((item) => item.state);
    const reviews = {
      nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
    };
    await poll([], { reviews });
    expect(await states()).toEqual(['waiting', 'waiting']);
    await daemon.mcp.call({ sessionEnv: id, parentPid: 0 }, 'report_status', {
      summary: 'Export changes.',
      phases: [{ title, state: 'waiting', items: [{ title: items[0]!.title, state: 'done' }] }],
    });
    await poll([], { reviews, state: 'CLOSED', closedAt: new Date().toISOString() });
    expect(await states()).toEqual(['done', 'done']);
    world.answer([], { reviews });
    await daemon.reviewPoller.read(id);
    expect(await states()).toEqual(['done', 'waiting']);
  });

  it('does not count a resolved inline comment as approval of a new target', async () => {
    const { client, repo } = world.env;
    const sessionId = world.session.id;
    await report();
    const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
    const reviews = { nodes: [approval] };
    await poll([], { reviews });
    const baseRefName = 'develop';
    await poll([], { reviews, baseRefName });
    const request = asked();
    await client.request('reviews.addDraft', {
      sessionId,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      body: request.body,
      origin: 'you',
      head: repo.head,
    });
    const { reviewId } = await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body: '',
      head: repo.head,
      base: repo.mergeBase,
      baseRefName,
    });
    const resolved = {
      ...thread('T_1', [request], 'owner'),
      reviewOf: { nodes: [{ pullRequestReview: { id: reviewId! } }] },
    };
    const confirmed = { nodes: [approval, world.ownReviews().at(-1)!] };
    await poll([resolved], { baseRefName, reviews: confirmed });
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    await poll([resolved], {
      baseRefName,
      reviews: confirmed,
      state: 'CLOSED',
      closedAt: new Date().toISOString(),
    });
    expect((await phases()).flat()).not.toContain('Approve the pull request');
  });

  it.each(['approval', 'closure'])(
    'discards late %s while a newer open read verifies its target',
    async (late) => {
      const { daemon, host, repo } = world.env;
      await report();
      const reviews = { nodes: [] };
      await poll([], { reviews });
      const earlier = Promise.withResolvers<void>();
      const newer = Promise.withResolvers<void>();
      const fetch = host.fetchItems.bind(host);
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      world.answer([], {
        reviews: { nodes: [approval] },
        ...(late === 'closure' && { state: 'CLOSED', closedAt: new Date().toISOString() }),
      });
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        await earlier.promise;
        return read;
      });
      const old = daemon.reviewPoller.poll();
      const git = vi
        .mocked(fetchCommits)
        .mockClear()
        .mockImplementationOnce(async () => {
          await newer.promise;
          return true;
        });
      world.answer([], { reviews, baseRefOid: late === 'closure' ? repo.baseTip : repo.head });
      if (late === 'closure') vi.mocked(mergeBase).mockResolvedValueOnce(null);
      const latest = daemon.reviewPoller.read(world.session.id);
      try {
        await waitFor(() => git.mock.calls.length > 0);
        earlier.resolve();
        await old;
        expect(world.record().state).toBe('open');
        expect((await phases()).flat()).not.toContain('done');
        if (late === 'approval') expect(world.record().hostData.openTarget?.mergeBase).toBeNull();
      } finally {
        earlier.resolve();
        newer.resolve();
        await Promise.all([old, latest]);
      }
    },
  );

  it.each(['CLOSED', 'MERGED'])(
    'counts only approvals submitted by the time the pull request was %s',
    async (state) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const closed = closePullRequest(state);
      const after = new Date(Date.parse(closed.closedAt) + 1000).toISOString();
      const late = world.ownReview('late', 'APPROVED', repo.head, after);
      await poll([], { ...closed, reviews: { nodes: [late] } });
      await status();
      expect(step().state).toBe('waiting');
      expect(world.record().following.approvedDiff).toBeUndefined();
      expect((await world.view()).host!.sentReviews.at(-1)?.id).toBe(late.id);

      const onTime = world.ownReview('on-time', 'APPROVED', repo.head, closed.closedAt);
      world.answer([], { ...closed, reviews: { nodes: [onTime, late] } });
      await daemon.reviewPoller.read(sessionId);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
      expect(world.record().following.approvedDiff?.reviewId).toBe(onTime.id);

      const dismissed = { ...onTime, state: 'DISMISSED', lastEditedAt: after };
      world.answer([], { ...closed, reviews: { nodes: [dismissed, late] } });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('waiting');
    },
  );

  it('does not restore a post-closure approval from an older review record', async () => {
    const { daemon, repo } = world.env;
    const closed = closePullRequest('CLOSED');
    const after = new Date(Date.parse(closed.closedAt) + 1000).toISOString();
    const late = world.ownReview('late', 'APPROVED', repo.head, after);
    await poll([], { ...closed, reviews: { nodes: [late] } });
    const { sessionId, head, base, baseRefName, following } = world.record();
    delete following.approvedDiff;
    daemon.store.updateReview(sessionId, {
      coveredReview: late.id,
      reviewedHead: head,
      reviewedBase: base,
      following: { ...following, reviewedBaseRef: baseRefName },
    });
    expect(world.record().following.approvedDiff).toBeUndefined();
  });

  it('preserves a verified head only for the same closure and restarts the polling window', async () => {
    const { daemon, repo } = world.env;
    const id = world.session.id;
    await report();
    const closedAt = Date.now() - 86400000;
    const submittedAt = new Date(closedAt - 1000).toISOString();
    const reviews = {
      nodes: [world.ownReview('R_1', 'APPROVED', repo.head, submittedAt)],
    };
    const first = {
      reviews,
      state: 'CLOSED',
      closedAt: new Date(closedAt).toISOString(),
    };
    await poll([], first);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    const { hostData } = world.record();
    delete hostData.baseAtClosure!.head;
    daemon.store.updateReview(id, { hostData });
    world.answer([], { ...first, headRefOid: null });
    await daemon.reviewPoller.read(id);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
    const now = Date.now();
    daemon.store.updateReview(id, { endedAt: now - 86400000 });
    world.answer([], { ...first, closedAt: new Date(now).toISOString(), headRefOid: null });
    await daemon.reviewPoller.read(id);
    expect(world.record().endedAt).toBeGreaterThanOrEqual(now);
    expect((await phases()).flat()).not.toContain('Approve the pull request');
    await daemon.reviewPoller.read(id);
    expect((await phases()).flat()).not.toContain('Approve the pull request');
  });

  it.each(['CLOSED', 'MERGED'])(
    'keeps the first known closing head when the host reports another commit (%s)',
    async (state) => {
      const { client, daemon, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [approval] };
      await poll([], { reviews });
      const closed = { ...closePullRequest(state), reviews };
      await poll([], { ...closed, headRefOid: null });
      await status();
      expect(step().state).toBe('waiting');
      world.answer([], { ...closed, headRefOid: repo.head });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('done');
      const newer = world.push({ 'added.txt': 'one\n' });
      world.answer([], { ...closed, headRefOid: newer });
      await daemon.reviewPoller.read(sessionId);
      expect(world.record().hostData.headRefOid).toBe(newer);
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
      if (state === 'CLOSED') {
        world.answer([], { reviews, headRefOid: newer, state: 'OPEN', closedAt: null });
        await daemon.reviewPoller.read(sessionId);
        await poll([], { ...closePullRequest('CLOSED'), reviews, headRefOid: newer });
        await status();
        expect(step().state).toBe('waiting');
      }
    },
  );

  it('retries an unpinned head after the first closure fetch fails', async () => {
    const { daemon, repo } = world.env;
    await report();
    const { git, fork } = repo;
    const headRefOid = git(
      fork,
      'commit-tree',
      `${repo.head}^{tree}`,
      '-p',
      repo.head,
      '-m',
      'Final push',
    );
    const reviews = {
      nodes: [world.ownReview('R_1', 'APPROVED', headRefOid, new Date().toISOString())],
    };
    await poll([], { reviews, headRefOid, state: 'CLOSED', closedAt: new Date().toISOString() });
    expect((await phases()).flat()).not.toContain('Approve the pull request');
    git(fork, 'push', '-q', 'origin', `${headRefOid}:refs/pull/1/head`);
    await daemon.reviewPoller.read(world.session.id);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it.each([
    ['CLOSED', 'dismissal'],
    ['MERGED', 'feedback'],
    ['CLOSED', 'approval'],
  ])(
    'waits for the discussion after a write races a %s snapshot with %s',
    async (state, change) => {
      const { daemon, client, repo, host } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      await poll([], { reviews: { nodes: [approval] } });
      await status();
      expect(step().state).toBe('done');
      const fetch = host.fetchItems.bind(host);
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        daemon.reviewSessions.countWrite(sessionId);
        return read;
      });
      const feedback = comment('C_1', world.author, 'Can you check this change?');
      await poll([], {
        ...closePullRequest(state),
        closedAt: feedback.createdAt,
        reviews: {
          nodes: [change === 'dismissal' ? { ...approval, state: 'DISMISSED' } : approval],
        },
        ...(change === 'feedback' && { comments: { totalCount: 1, nodes: [feedback] } }),
      });
      await status();
      expect(step().state).toBe('waiting');
      expect(world.record().hostData.baseAtClosure?.mergeBase).toBeNull();
      await daemon.reviewPoller.poll();
      await status();
      expect(world.record().hostData.baseAtClosure?.mergeBase).toBe(repo.mergeBase);
      expect(step().state).toBe(change === 'approval' ? 'done' : 'waiting');
    },
  );

  it.each(['main', 'develop'])(
    'keeps the original approval across a reply after upgrade on %s',
    async (baseRefName) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const threads = [thread('T_1', [asked()], 'owner')];
      await poll(threads, { reviews: { nodes: [approval] } });
      const { following } = world.record();
      delete following.approvedDiff;
      daemon.store.updateReview(sessionId, { following });
      if (baseRefName !== 'main')
        await poll(threads, { baseRefName, reviews: { nodes: [approval] } });
      await client.request('reviews.addDraft', {
        sessionId,
        replyTo: 'T_1',
        body: 'Thanks for checking.',
        origin: 'you',
      });
      await client.request('reviews.submit', {
        sessionId,
        event: 'comment',
        body: '',
        head: repo.head,
      });
      await poll(threads, {
        baseRefName,
        reviews: { nodes: [approval, world.ownReviews().at(-1)!] },
        state: 'CLOSED',
        closedAt: new Date().toISOString(),
      });
      await status();
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
        baseRefName === 'main' ? 'done' : 'waiting',
      );
      expect(world.record().following.approvedDiff).toEqual({
        reviewId: approval.id,
        head: repo.head,
        base: repo.mergeBase,
        baseRefName: 'main',
      });
    },
  );

  it.each(['error', 'missing', 'batch failure'])(
    'delivers the newer refresh’s reply after a poll returns %s',
    async (result) => {
      const { daemon, host } = world.env;
      const question = asked();
      await poll([thread('T_1', [question])]);
      const start = Promise.withResolvers<void>();
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        await start.promise;
        if (result === 'batch failure') throw new Error('offline');
        if (result === 'missing') return new Map();
        return new Map(refs.map((ref) => [itemKey(ref), new Error('offline')]));
      });
      const fetching = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      vi.mocked(fetchCommits).mockImplementationOnce(async () => {
        fetching.resolve();
        await release.promise;
        return true;
      });
      const polling = daemon.reviewPoller.poll();
      world.answer([
        thread('T_1', [question, comment('answer', world.author, 'Fixed the export.')]),
      ]);
      vi.mocked(mergeBase).mockResolvedValueOnce(null);
      const refresh = daemon.reviewPoller.refresh(world.session.id);
      try {
        await fetching.promise;
        start.resolve();
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        start.resolve();
        release.resolve();
        await Promise.all([polling, refresh]);
      }
      expect(world.sends()).toEqual([expect.stringContaining('Fixed the export.')]);
    },
  );

  it('notifies the next review while the first waits for the latest refresh to deliver a reply', async () => {
    const { daemon, host, repo } = world.env;
    const question = asked();
    await poll([thread('T_1', [question])]);
    const first = world.record();
    const other = sessionRecord({ id: 'other', cwd: repo.dir });
    daemon.store.insertSession(other);
    daemon.store.insertReview({
      ...first,
      sessionId: other.id,
      number: 2,
      url: 'https://github.com/acme/widgets/pull/2',
      createdAt: first.createdAt + 1,
    });
    const start = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const latest = Promise.withResolvers<void>();
    const fetch = host.fetchItems.bind(host);
    vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
      const snapshot = await fetch(refs);
      await start.promise;
      return snapshot;
    });
    const announce = vi.spyOn(daemon.reviewFollower, 'announce');
    const move = vi.spyOn(daemon.reviewSessions, 'moveToHead');
    const git = vi
      .mocked(fetchCommits)
      .mockClear()
      .mockImplementationOnce(async () => {
        await release.promise;
        return true;
      });
    const polling = daemon.reviewPoller.poll();
    vi.mocked(mergeBase).mockResolvedValueOnce(null);
    const refresh = daemon.reviewPoller.refresh(first.sessionId);
    let newer: Promise<string | null> | undefined;
    try {
      await waitFor(() => git.mock.calls.length > 0);
      start.resolve();
      await waitFor(
        () => announce.mock.calls.some(([id]) => id === other.id),
        2000,
        () => 'the second review to receive its notification',
      );
      expect(move).not.toHaveBeenCalledWith(first.sessionId);
      expect(announce).not.toHaveBeenCalledWith(first.sessionId);
      world.answer([
        thread('T_1', [question, comment('answer', world.author, 'Fixed the export.')]),
      ]);
      const fetching = Promise.withResolvers<void>();
      git.mockImplementationOnce(async () => {
        fetching.resolve();
        await latest.promise;
        return true;
      });
      newer = daemon.reviewPoller.refresh(first.sessionId);
      await fetching.promise;
      release.resolve();
      await refresh;
      expect(move).not.toHaveBeenCalledWith(first.sessionId);
      expect(announce).not.toHaveBeenCalledWith(first.sessionId);
    } finally {
      start.resolve();
      release.resolve();
      latest.resolve();
      await Promise.all([polling, refresh, newer]);
    }
    expect(move).toHaveBeenCalledWith(first.sessionId);
    expect(announce).toHaveBeenCalledWith(first.sessionId);
    expect(world.sends()).toEqual([expect.stringContaining('Fixed the export.')]);
  });

  it.each(['new', 'existing'])(
    'keeps approval pending while the host omits the base of the pinned head (%s approval)',
    async (when) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      await poll([], { reviews: when === 'existing' ? reviews : { nodes: [] } });
      await status();
      if (when === 'existing') expect(step().state).toBe('done');
      await poll([], { reviews, baseRefOid: null });
      expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('next');
      expect(world.record().hostData.openTarget?.mergeBase).toBeNull();
      await poll([], { reviews });
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each(['CLOSED', 'MERGED'])(
    'keeps the approval step blocked on a %s PR if the approval arrived without a target tip',
    async (state) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      await poll([], { reviews, baseRefOid: null });
      expect(world.record().coveredReview).toBe('R_1');
      await poll([], { reviews, ...closePullRequest(state) });
      await status();
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe('waiting');
      expect(world.record().following.approvedDiff).toBeUndefined();
    },
  );

  it.each([
    ['OPEN', 'different branch'],
    ['CLOSED', 'different branch'],
    ['MERGED', 'different branch'],
    ['OPEN', 'unknown base'],
    ['CLOSED', 'unknown base'],
    ['MERGED', 'unknown base'],
    ['OPEN', 'same target'],
    ['CLOSED', 'same target'],
    ['MERGED', 'same target'],
  ])(
    'checks the target of an approval seen during a failed fetch (%s, %s)',
    async (state, target) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      const baseRefName = target === 'different branch' ? 'develop' : 'main';
      const baseRefOid = target === 'unknown base' ? 'c'.repeat(40) : repo.baseTip;
      if (baseRefName === 'main') vi.mocked(mergeBase).mockResolvedValueOnce(null);
      vi.mocked(fetchCommits).mockResolvedValueOnce(false);
      await poll([], { reviews, baseRefName, baseRefOid });
      expect(await turn()).toBe('verifying');
      expect(world.record().following.approvedDiff).toBeUndefined();
      const open = state === 'OPEN';
      await poll([], { reviews, ...(open ? {} : closePullRequest(state)) });
      await status();
      const same = target === 'same target';
      const pending = open ? 'next' : 'waiting';
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(same ? 'done' : pending);
      expect(world.record().following.approvedDiff?.reviewId).toBe(same ? 'R_1' : undefined);
    },
  );

  it('keeps the first target of an approval when the PR closes during a fetch', async () => {
    const { daemon, repo } = world.env;
    await report();
    const reviews = {
      nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
    };
    const gate = Promise.withResolvers<boolean>();
    const fetch = vi.mocked(fetchCommits).mockClear().mockReturnValueOnce(gate.promise);
    world.answer([], { reviews, baseRefName: 'develop' });
    const reading = daemon.reviewPoller.poll();
    try {
      await waitFor(() => fetch.mock.calls.length > 0);
      world.answer([], { reviews, ...closePullRequest('CLOSED') });
      await daemon.reviewPoller.read(world.session.id);
    } finally {
      gate.resolve(true);
      await reading;
    }
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    expect(world.record().following.approvedDiff).toBeUndefined();
  });

  it('checks an approval first seen at merge when GitHub supplies the merge commit later', async () => {
    const { daemon, repo } = world.env;
    await report();
    const merged = {
      reviews: { nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())] },
      ...closePullRequest('MERGED'),
    };
    await poll([], { ...merged, mergeCommit: null });
    expect(world.record().reviewedHead).toBe(repo.head);
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    world.answer([], merged);
    await daemon.reviewPoller.read(world.session.id);
    expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
  });

  it.each([true, false])(
    'reports target verification even before the first review (own PR %s)',
    async (own) => {
      if (own)
        world.env.daemon.store.updateReview(world.session.id, { isOwn: true, author: 'owner' });
      const reviews = { nodes: [] };
      const checking = await poll([], { reviews, baseRefOid: null });
      expect(checking.verifyingTarget).toBe(true);
      const verified = await poll([], { reviews, baseRefOid: world.env.repo.baseTip });
      expect(verified.verifyingTarget).toBeUndefined();
    },
  );

  it.each(['same', 'moved'])(
    'keeps the fallback diff unverified until the host supplies the %s base',
    async (target) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      await poll([], { reviews });
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      const missing = { reviews, headRefOid, reviewDecision: 'APPROVED', baseRefOid: null };
      await poll([], missing);
      world.setFollowing({ headAt: 0 });
      await poll([], missing);
      expect(world.record()).toMatchObject({ head: headRefOid, base: repo.mergeBase });
      await assess({ outcome: 'approve', reason: 'The visible changes look good.' });
      await status();
      expect(step().state).toBe('next');
      expect(await turn()).toBe('verifying');
      expect((await world.view()).approval?.waitsOn).toBe('verifying');
      expect(world.record().hostData.openTarget?.mergeBase).toBeNull();
      await poll([], { ...missing, baseRefOid: target === 'same' ? repo.baseTip : repo.head });
      if (target === 'moved') {
        expect(await phases()).toContainEqual(['Review changes', 'doing']);
        expect(step().state).toBe('next');
        await assess({ outcome: 'approve', reason: 'The revised diff also looks good.' });
      }
      expect(await phases()).toContainEqual(['Approve the pull request', 'done']);
      expect(step().state).toBe('done');
    },
  );

  it.each(['main', 'develop'])(
    'recovers the approved diff after a lost response and later feedback on %s',
    async (baseRefName) => {
      const { daemon, client, host, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      await poll([]);
      await client.request('reviews.setPermission', { sessionId, permission: 'after_review' });
      const send = host.submitReview.bind(host);
      vi.spyOn(host, 'submitReview').mockImplementationOnce(async (input) => {
        await send(input);
        throw new Error(MAY_HAVE_PUBLISHED_TEXT);
      });
      await assess({ outcome: 'approve', reason: 'Everything is settled.' });
      await daemon.reviewApprover.run(sessionId);
      expect(world.record().following.approvals.at(-1)?.reviewId).toBeNull();
      const approval = world.ownReviews().at(-1)!;
      await poll([], { baseRefName });
      expect(world.record().following.approvals.at(-1)?.reviewId).toBe(approval.id);
      const request = asked();
      const feedback = world.ownReview('R_3', 'COMMENTED', repo.head, request.createdAt);
      const reviews = { nodes: [...world.ownReviews(), feedback] };
      const discussion = {
        ...thread('T_3', [request]),
        reviewOf: { nodes: [{ pullRequestReview: { id: feedback.id } }] },
      };
      await poll([discussion], { reviews, baseRefName });
      expect(world.record().following.assessment).toBeNull();
      await poll([{ ...discussion, isResolved: true, resolvedBy: { login: 'owner' } }], {
        reviews,
        baseRefName,
        state: 'CLOSED',
        closedAt: new Date().toISOString(),
      });
      await status();
      expect(step().state).toBe(baseRefName === 'main' ? 'done' : 'waiting');
      expect(world.record().following.approvedDiff).toEqual({
        reviewId: approval.id,
        head: repo.head,
        base: repo.mergeBase,
        baseRefName: 'main',
      });
    },
  );

  it('cannot verify a fast-forward from the target at manual approval alone', async () => {
    const { daemon, repo, client } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const { git, origin, head, mergeBase } = repo;
    git(origin, 'update-ref', 'refs/heads/main', mergeBase);
    world.answer([], { baseRefOid: mergeBase, reviews: { nodes: [] } });
    await daemon.reviewSessions.submit({ sessionId, event: 'approve', body: '', head });
    await status();
    expect(world.record().hostData.openTarget).toMatchObject({ name: 'main', mergeBase });
    expect(step().state).not.toBe('done');
    git(origin, 'update-ref', 'refs/heads/main', head);
    await poll([], {
      reviews: { nodes: world.ownReviews().slice(1) },
      state: 'MERGED',
      closedAt: new Date().toISOString(),
      baseRefOid: head,
      mergeCommit: { oid: head },
    });
    expect(await phases()).not.toContainEqual(['Approve the pull request', 'done']);
    expect(step().state).toBe('waiting');
  });

  it.each(['immediate', 'advanced', 'delayed', 'unverified', 'retargeted', 'pushed'])(
    'leaves a multi-commit fast-forward unverified without the target at merge time (%s)',
    async (scenario) => {
      const { daemon, repo, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const { git, origin, mergeBase } = repo;
      git(origin, 'update-ref', 'refs/heads/main', mergeBase);
      const head = repo.pushHead();
      const open = { headRefOid: head, baseRefOid: mergeBase };
      await poll([], { ...open, reviews: { nodes: [] } });
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', head, new Date().toISOString())],
      };
      await poll([], { ...open, reviews });
      await status();
      expect(step().state).toBe('done');
      if (scenario === 'unverified') await poll([], { ...open, reviews, baseRefOid: null });
      if (scenario === 'advanced') git(origin, 'update-ref', 'refs/heads/main', repo.head);
      const mergedHead = scenario === 'pushed' ? repo.pushHead() : head;
      const branch = scenario === 'retargeted' ? 'release' : 'main';
      git(origin, 'update-ref', `refs/heads/${branch}`, mergedHead);
      const merged = {
        reviews,
        state: 'MERGED',
        closedAt: new Date().toISOString(),
        headRefOid: mergedHead,
        baseRefName: branch,
        baseRefOid: mergedHead,
        mergeCommit: { oid: mergedHead },
      };
      if (scenario === 'delayed') {
        await poll([], { ...merged, mergeCommit: null });
        await status();
        expect(step().state).toBe('waiting');
        world.answer([], merged);
        await daemon.reviewPoller.read(sessionId);
      } else await poll([], merged);
      await status();
      expect(step().state).toBe('waiting');
      expect(world.record().hostData.baseAtClosure?.mergeBase).toBeNull();
    },
  );

  it('retries the merge commit when the target already contains the head', async () => {
    const { daemon, repo, client } = world.env;
    const sessionId = world.session.id;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: sessionId,
    });
    const step = () => daemon.projects.get(project.id).steps.at(-1)!;
    const { git, dir, head, baseTip } = repo;
    const tree = git(dir, 'rev-parse', `${head}^{tree}`);
    const oid = git(dir, 'commit-tree', tree, '-p', baseTip, '-p', head, '-m', 'Merge');
    const reviews = { nodes: [world.ownReview('R_1', 'APPROVED', head, new Date().toISOString())] };
    await poll([], { reviews });
    const merged = {
      reviews,
      state: 'MERGED',
      closedAt: new Date().toISOString(),
      baseRefOid: oid,
    };
    await poll([], { ...merged, mergeCommit: null });
    await status();
    expect(step().state).toBe('waiting');
    expect(world.record().hostData.baseAtClosure?.mergeBase).toBeNull();
    world.answer([], { ...merged, mergeCommit: { oid } });
    await daemon.reviewPoller.read(sessionId);
    await status();
    expect(step().state).toBe('done');
    expect(world.record().hostData.baseAtClosure?.mergeBase).toBe(repo.mergeBase);
  });

  it.each(['OPEN', 'CLOSED'])(
    'preserves a verified target across a concurrent discussion write (%s)',
    async (state) => {
      const { daemon, host, repo, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const snapshot = { reviews: { nodes: [approval] }, reviewDecision: 'APPROVED' };
      const threads = [thread('T_1', [comment('C_1', 'pat')])];
      await poll(threads, snapshot);
      if (state === 'CLOSED') await poll(threads, { ...snapshot, ...closePullRequest(state) });
      await status();
      expect(step().state).toBe('done');
      const fetch = host.fetchItems.bind(host);
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        await client.request('reviews.resolveThread', {
          sessionId,
          threadId: 'T_1',
          resolved: true,
        });
        return read;
      });
      await daemon.reviewPoller.refresh(sessionId);
      await status();
      expect(world.record().hostThreads[0]?.resolved).toBe(true);
      const { openTarget, baseAtClosure } = world.record().hostData;
      expect((state === 'OPEN' ? openTarget : baseAtClosure)?.mergeBase).toBe(repo.mergeBase);
      expect(step().state).toBe('done');
    },
  );

  it.each(['reply', 'resolution'])(
    'reopens an approval when the poll sees new feedback during a %s',
    async (action) => {
      const { daemon, host, repo, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const approval = world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString());
      const snapshot = { reviews: { nodes: [approval] }, reviewDecision: 'APPROVED' };
      const start = comment('C_1', 'pat');
      const threads = [thread('T_1', [start])];
      await poll(threads, snapshot);
      await status();
      expect(step().state).toBe('done');
      const fetch = host.fetchItems.bind(host);
      const body = 'Thanks for checking.';
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        const threadId = 'T_1';
        if (action === 'reply')
          await client.request('reviews.reply', {
            sessionId,
            target: { kind: 'thread', threadId },
            body,
          });
        else await client.request('reviews.resolveThread', { sessionId, threadId, resolved: true });
        return read;
      });
      const question = comment('Q', world.author, 'Can you check empty rows?');
      const update = { ...snapshot, comments: { totalCount: 1, nodes: [question] } };
      const view = await poll(threads, update);
      await status();
      expect(step().state).not.toBe('done');
      expect(await turn()).not.toBe('approved');
      expect(view.verifyingTarget).toBeUndefined();
      const local = view.hostThreads[0]!;
      if (action === 'reply') expect(local.comments.at(-1)?.body).toBe(body);
      else expect(local.resolved).toBe(true);
      const replies = action === 'reply' ? [comment(local.comments.at(-1)!.id, 'owner', body)] : [];
      await poll([thread('T_1', [start, ...replies], local.resolvedBy)], update);
      expect(world.sends().at(-1)).toContain(question.body);
      await status();
      expect(step().state).not.toBe('done');
    },
  );

  it('allows submission on the verified new head after a thread resolution during repinning', async () => {
    const { client, repo, host } = world.env;
    const sessionId = world.session.id;
    const threads = [thread('T_1', [comment('C_1', 'pat')])];
    const reviews = { nodes: [] };
    await poll(threads, { reviews });
    const head = world.push({ 'added.txt': 'one\n' });
    const fetch = vi.mocked(fetchCommits);
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementationOnce(async (...args) => {
      await client.request('reviews.resolveThread', { sessionId, threadId: 'T_1', resolved: true });
      return original(...args);
    });
    const view = await poll(threads, { headRefOid: head, reviews });
    expect(world.record().hostThreads[0]?.resolved).toBe(true);
    expect(view.head).toBe(head);
    expect(view.base).toBe(repo.mergeBase);
    expect(view.verifyingTarget).toBeUndefined();
    await client.request('reviews.submit', {
      sessionId,
      event: 'comment',
      body: 'Keep the new file.',
      head,
      base: view.base,
      baseRefName: view.pullRequest.baseRefName,
    });
    expect(host.submitted).toMatchObject([{ commit: head }]);
  });

  it('pauses approval advice until a fresh poll saves the discussion', async () => {
    const { daemon, host, client } = world.env;
    const sessionId = world.session.id;
    await report();
    await poll([]);
    await assess({ outcome: 'approve', reason: 'Everything is settled.' });
    expect((await world.view()).advice?.outcome).toBe('approve');
    daemon.store.updateSession(sessionId, { state: 'idle' });
    const fetch = host.fetchItems.bind(host);
    vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
      const read = await fetch(refs);
      daemon.reviewSessions.countWrite(sessionId);
      return read;
    });
    const question = comment('question', world.author, 'Can you check this again?');
    const snapshot = { comments: { totalCount: 1, nodes: [question] } };
    const delayed = await poll([], snapshot);
    expect(delayed.host?.discussionPending).toBe(true);
    expect(delayed.advice).toBeNull();
    expect(delayed.approval?.waitsOn).toBe('discussion');
    expect(await turn()).toBe('discussion');
    const listed = (await client.request('sessions.list', {})).find(({ id }) => id === sessionId);
    expect(listed?.state).toBe('idle');
    expect((await status()).phases).toContainEqual(
      expect.objectContaining({
        title: 'Review changes',
        state: 'doing',
        note: 'Waiting for the latest discussion from GitHub.',
      }),
    );
    const fresh = await poll([], snapshot);
    expect(fresh.approval?.waitsOn).toBe('agent');
    expect(world.sends().at(-1)).toContain(question.body);
    await assess({ outcome: 'approve', reason: 'The question is answered.' });
    expect((await world.view()).advice?.outcome).toBe('approve');
  });

  it.each(['same head', 'new head'])(
    'waits for the discussion when a write races open target verification on the %s',
    async (when) => {
      const { daemon, host, repo, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', repo.head, new Date().toISOString())],
      };
      await poll([], { reviews });
      const unverified = {
        reviews,
        reviewDecision: 'APPROVED',
        baseRefOid: null,
        headRefOid: world.push({ 'changed.txt': 'one\nTHREE\nthree\n' }),
      };
      if (when === 'same head') {
        await poll([], unverified);
        world.setFollowing({ headAt: 0 });
        await poll([], unverified);
        await assess({ outcome: 'approve', reason: 'The visible changes look good.' });
      }
      const fetch = host.fetchItems.bind(host);
      vi.spyOn(host, 'fetchItems').mockImplementationOnce(async (refs) => {
        const read = await fetch(refs);
        daemon.reviewSessions.countWrite(sessionId);
        return read;
      });
      const question = comment('C_1', world.author, 'Can you check this?');
      await poll([], {
        ...unverified,
        baseRefOid: repo.baseTip,
        comments: { totalCount: 1, nodes: [question] },
      });
      await status();
      expect(step().state).toBe('next');
      expect(world.record().head).toBe(unverified.headRefOid);
      expect(world.record().hostData.openTarget?.mergeBase).toBe(repo.mergeBase);
      expect((await world.view()).verifyingTarget).toBeUndefined();
      expect(world.record().hostData.comments).toEqual([]);
      expect((await world.view()).approval?.waitsOn).toBe('discussion');
      expect(await turn()).toBe('discussion');
      await daemon.reviewPoller.poll();
      await status();
      expect(world.record().hostData.openTarget?.mergeBase).toBe(repo.mergeBase);
      expect(world.record().hostData.comments[0]?.id).toBe(question.id);
      expect(step().state).not.toBe('done');
      expect(world.sends().at(-1)).toContain(question.body);
      await assess({ outcome: 'approve', reason: 'The change answers the question.' });
      await status();
      expect(step().state).toBe('done');
    },
  );

  it.each(['before', 'after', 'reassessed', 'assessed first', 'at closure'])(
    'checks an external approval first seen after retargeting (%s)',
    async (when) => {
      const { daemon, client, repo } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const previous = { nodes: when === 'assessed first' ? world.ownReviews() : [] };
      await poll([], { reviews: previous });
      const before = Date.now();
      const baseRefName = 'develop';
      await poll([], { baseRefName, reviews: previous });
      if (when === 'assessed first')
        await assess({ outcome: 'approve', reason: 'The change works on develop.' });
      const at = when === 'after' ? Date.now() + 1000 : before;
      const reviews = {
        nodes: [
          ...previous.nodes,
          world.ownReview('R_2', 'APPROVED', repo.head, new Date(at).toISOString()),
        ],
      };
      if (when !== 'at closure') await poll([], { baseRefName, reviews });
      if (when === 'reassessed') {
        expect(await turn()).toBe('agent');
        await assess({ outcome: 'approve', reason: 'The change also works on develop.' });
      }
      const closedAt = new Date(Math.max(Date.now(), at + 1000)).toISOString();
      await poll([], { baseRefName, reviews, state: 'CLOSED', closedAt });
      await status();
      expect(step().state).toBe(when === 'before' || when === 'at closure' ? 'waiting' : 'done');
    },
  );

  it.each(['unchanged', 'new branch', 'earlier PR commit'])(
    'counts a delayed approval of a new push only on its original target (%s)',
    async (change) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      await poll([], { reviews: { nodes: [] } });
      const headRefOid = world.push({ 'changed.txt': 'one\nTHREE\nthree\n' });
      const approval = world.ownReview('R_1', 'APPROVED', headRefOid, new Date().toISOString());
      const target = {
        headRefOid,
        baseRefName: change === 'new branch' ? 'develop' : 'main',
        baseRefOid: change === 'earlier PR commit' ? repo.head : repo.baseTip,
      };
      await poll([], { ...target, reviews: { nodes: [] } });
      const snapshot = { ...target, reviews: { nodes: [approval] } };
      await poll([], snapshot);
      await status();
      expect(step().state).toBe(change === 'unchanged' ? 'done' : 'next');
      await poll([], { ...snapshot, state: 'CLOSED', closedAt: new Date().toISOString() });
      await status();
      expect(step().state).toBe(change === 'unchanged' ? 'done' : 'waiting');
    },
  );

  it.each([
    ['CLOSED', 'missing'],
    ['MERGED', 'missing'],
    ['MERGED', 'force-pushed'],
  ] as const)(
    'keeps approval open for a %s PR with a %s target tip until the diff can be verified',
    async (state, target) => {
      const { daemon, repo, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () => daemon.projects.get(project.id).steps.at(-1)!;
      const { git, dir, head, baseTip } = repo;
      const reviews = {
        nodes: [world.ownReview('R_1', 'APPROVED', head, new Date().toISOString())],
      };
      await poll([], { reviews });
      const closed = { state, reviews, closedAt: new Date().toISOString(), mergeCommit: null };
      await poll([], { ...closed, baseRefOid: target === 'missing' ? null : baseTip });
      await status();
      expect(step().state).toBe('waiting');
      world.answer([], { ...closed, baseRefOid: baseTip });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('waiting');
      if (state === 'MERGED') {
        const tree = git(dir, 'rev-parse', `${head}^{tree}`);
        const oid = git(dir, 'commit-tree', tree, '-p', baseTip, '-p', head, '-m', 'Merge');
        world.answer([], { ...closed, mergeCommit: { oid } });
      } else {
        world.answer([], { state: 'OPEN', reviews, closedAt: null });
        await daemon.reviewPoller.read(sessionId);
        world.answer([], { ...closed, closedAt: new Date().toISOString(), baseRefOid: baseTip });
      }
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step().state).toBe('done');
    },
  );

  it.each([false, true])(
    'keeps a separate fix open after the owner resolves a thread (reassessed %s)',
    async (reassessed) => {
      const { daemon, client, repo } = world.env;
      await report();
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: world.session.id,
      });
      const approval = world.ownReview('R_2', 'APPROVED', repo.head, new Date().toISOString());
      const reviews = { nodes: [...world.ownReviews(), approval] };
      await poll([], { reviews });
      const comments = [asked(), comment('answer', world.author, 'I will fix it.')];
      await poll([thread('T_1', comments)], { reviews });
      await assess({
        concerns: [decide('T_1', { decision: 'waiting' })],
        outcome: 'wait',
        reason: 'The author also needs to fix the export of blank rows.',
      });
      const resolved = thread('T_1', comments, 'owner');
      await poll([resolved], { reviews });
      expect(await turn()).toBe('author');
      expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
      if (reassessed)
        await assess({
          concerns: [decide('T_1')],
          outcome: 'approve',
          reason: 'Both fixes work.',
        });
      await poll([resolved], { reviews, ...closePullRequest('CLOSED') });
      await status();
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
        reassessed ? 'done' : 'waiting',
      );
    },
  );

  it.each([
    ['same head', 'first fetch'],
    ['new head', 'first fetch'],
    ['same head', 'during retry'],
    ['new head', 'during retry'],
    ['new head', 'after retry'],
    ['same head', 'closed on retry'],
    ['new head', 'different tip'],
  ])('counts an approval made while fetching only for that target (%s, %s)', async (push, when) => {
    const { daemon, client, repo } = world.env;
    await report();
    const project = await client.request('projects.create', {
      name: 'Export',
      fromSessionId: world.session.id,
    });
    const empty = { nodes: [] };
    await poll([], { reviews: empty });
    const headRefOid =
      push === 'new head' ? world.push({ 'changed.txt': 'one\nTHREE\nthree\n' }) : repo.head;
    const target = { headRefOid, baseRefName: 'develop', baseRefOid: repo.baseTip };
    const fetch = vi.mocked(fetchCommits);
    const original = fetch.getMockImplementation()!;
    let approvedAt = 0;
    fetch.mockImplementationOnce(async (...args) => {
      const before = Date.now();
      await waitFor(() => Date.now() > before);
      approvedAt = Date.now();
      await waitFor(() => Date.now() > approvedAt);
      return when === 'first fetch' ? original(...args) : false;
    });
    await poll([], { ...target, reviews: empty });
    expect(approvedAt).toBeGreaterThan(0);
    const reviews = {
      nodes: [world.ownReview('R_1', 'APPROVED', headRefOid, new Date(approvedAt).toISOString())],
    };
    if (when === 'after retry') await poll([], { ...target, reviews: empty });
    if (when === 'different tip') target.baseRefOid = repo.head;
    if (when !== 'closed on retry') {
      await poll([], { ...target, reviews });
      await status();
      expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
        when === 'different tip' ? 'next' : 'done',
      );
    }
    await poll([], { ...target, reviews, ...closePullRequest('CLOSED') });
    await status();
    expect(daemon.projects.get(project.id).steps.at(-1)!.state).toBe(
      when === 'different tip' ? 'waiting' : 'done',
    );
  });

  it.each(['open', 'closed', 'closed without the old step'])(
    'keeps PR and artifact links when the approval moves to a new step while %s',
    async (state) => {
      const { daemon, client } = world.env;
      const sessionId = world.session.id;
      const preview = daemon.store.addArtifact(sessionId, {
        kind: 'other',
        title: 'Preview',
        path: null,
        url: 'https://example.com/export',
      });
      const links = [
        { kind: 'pr' as const, url: world.record().url, number: 1 },
        { kind: 'artifact' as const, artifactId: preview.id },
      ];
      const title = 'Approve the pull request';
      const summary = 'Export changes.';
      daemon.store.setStatus(sessionId, summary, [{ title, state: 'waiting', links }], null);
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const steps = () => daemon.projects.get(project.id).steps;
      await report();
      expect(steps()[0]!.links).toEqual(links);
      await client.request('projects.changePlan', {
        projectId: project.id,
        changes: [{ kind: 'add', title: 'Approve export', after: steps()[0]!.id, sessionId: null }],
      });
      const stepId = steps()[1]!.id;
      const reviews = { nodes: [] };
      if (state !== 'open') await poll([], { ...closePullRequest('CLOSED'), reviews });
      if (state === 'closed without the old step') {
        await client.request('projects.changePlan', {
          projectId: project.id,
          sessionId,
          changes: [{ kind: 'remove', stepId: steps()[0]!.id }],
        });
        await report();
      }
      const closed = {
        title: 'Pull request closed',
        state: 'done',
        items: [{ title: 'Approval skipped', state: 'waiting', step_id: stepId }],
      };
      await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
        summary,
        phases: [state === 'open' ? { title, state: 'next', step_id: stepId } : closed],
      });
      await report();
      expect(steps().at(-1)).toMatchObject({
        sessionId,
        links,
        state: state === 'open' ? 'next' : 'waiting',
      });
      world.answer([], { state: 'OPEN', closedAt: null, reviews });
      await daemon.reviewPoller.read(sessionId);
      expect((await status()).phases.find((phase) => phase.title === title)).toMatchObject({
        stepId,
        links,
        pullRequest: world.record().url,
      });
    },
  );

  it.each(['phase', 'item'])(
    'keeps the PR and file links when a report first links an earlier approval %s',
    async (where) => {
      const { daemon, client } = world.env;
      const sessionId = world.session.id;
      const projectId = (await client.request('projects.create', { name: 'Export' })).id;
      await client.request('projects.addSession', { sessionId, projectId });
      await client.request('projects.changePlan', {
        projectId,
        changes: [{ kind: 'add', title: 'Approve export', after: null, sessionId: null }],
      });
      const step = () => daemon.projects.get(projectId).steps[0]!;
      const title = 'Approve the pull request';
      const pullRequest = world.record().url;
      const links = [
        { kind: 'pr' as const, url: pullRequest, number: 1 },
        { kind: 'file' as const, path: 'changed.txt' },
      ];
      const approval = { title, state: 'waiting' as const, links };
      const notes = { title: 'Review notes', state: 'waiting' as const, items: [approval] };
      daemon.store.setStatus(
        sessionId,
        'Export changes.',
        [where === 'phase' ? approval : notes],
        null,
      );
      await report();
      const earlier = (await read()).phases.at(-1);
      const entry = where === 'phase' ? earlier : earlier.items[0];
      entry.step_id = step().id;
      if (where === 'phase') delete entry.links;
      await daemon.mcp.call({ sessionEnv: sessionId, parentPid: 0 }, 'report_status', {
        summary: 'Export changes.',
        phases: [earlier],
      });
      expect(step()).toMatchObject({ sessionId, links, state: 'next' });
      expect((await status()).phases.find((phase) => phase.title === title)).toMatchObject({
        stepId: step().id,
        links,
        pullRequest,
      });
      await poll([], { ...closePullRequest('CLOSED'), reviews: { nodes: [] } });
      await report();
      expect(step()).toMatchObject({ links, state: 'waiting' });
      world.answer([], { state: 'OPEN', closedAt: null, reviews: { nodes: [] } });
      await daemon.reviewPoller.read(sessionId);
      await status();
      expect(step()).toMatchObject({ links, state: 'next' });
    },
  );
});

describe('the phases of autoreview', manyGitCommands, () => {
  const pr = autoreview();
  const { report, phases } = reports(pr.world);

  it('keeps waiting for a fix if a new review finds a problem after the owner approved', async () => {
    await report();
    await pr.approveAsOwner();
    pr.alter({ reviewDecision: 'APPROVED' });
    await pr.push('one\nTHREE\nthree\n');
    await pr.propose('This never ends.');
    await pr.world.assess({ outcome: 'wait', reason: 'The author must fix the loop.' });
    await pr.world.env.daemon.roundSender.run(pr.world.session.id);
    expect(pr.submitted().at(-1)?.event).toBe('comment');
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    await pr.settle();
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect((await pr.world.view()).approval?.waitsOn).toBe('author');
  });

  it('updates the phase if the agent starts after the terminal opens', async () => {
    await report();
    const running = vi.spyOn(pr.world.env.daemon.sessions, 'agentRunning').mockReturnValue(false);
    try {
      await pr.push('one\nTHREE\nthree\n');
      expect(await phases()).toContainEqual(['Review the pull request', 'waiting']);
      running.mockReturnValue(true);
      await pr.read();
      expect(await phases()).toContainEqual(['Review the pull request', 'doing']);
    } finally {
      running.mockRestore();
    }
  });

  it('keeps the first review open while the host blocks submission', async () => {
    await report();
    const { host } = pr.world.env;
    host.pendingTexts = ['My own words.'];
    await pr.read();
    await pr.propose('Why?');
    await pr.assess({ outcome: 'wait', reason: 'The author must answer.' });
    expect(pr.submitted()).toEqual([]);
    expect((await phases()).slice(0, 2)).toEqual([
      ['Review the pull request', 'waiting'],
      ['Wait for the author', 'next'],
    ]);
    host.pendingTexts = null;
    await pr.settle();
    expect(pr.submitted()).toHaveLength(1);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
  });

  it('waits for the author after a first assessment that sends no comments', async () => {
    await report();
    await pr.assess({ outcome: 'wait', reason: 'The author is preparing a fix.' });
    expect(pr.submitted()).toEqual([]);
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    await pr.push('one\nTHREE\nthree\n');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    await pr.assess({ outcome: 'ask_owner', author_asks: true, reason: 'Do we still need it?' });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
  });

  it('keeps completed follow-up work after a silent first review', async () => {
    await report();
    await pr.assess({ outcome: 'wait', reason: 'The author is preparing a fix.' });
    await pr.push('one\nTHREE\nthree\n');
    await pr.assess({ outcome: 'approve', reason: 'The author fixed it.' });
    const completed = [
      ['Wait for the author', 'done'],
      ['Review changes', 'done'],
    ];
    expect((await phases()).slice(1, 3)).toEqual(completed);
    await pr.change({ state: 'CLOSED', closedAt: new Date().toISOString() });
    expect((await phases()).slice(1, 3)).toEqual(completed);
  });

  it('waits for the author to mark a clean draft ready', async () => {
    await pr.change({ isDraft: true });
    await report();
    await pr.assess({ outcome: 'approve', reason: 'Everything is settled.' });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect(pr.submitted()).toEqual([]);
    await pr.push('one\nTHREE\nthree\n');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
  });

  it.each(['ask', 'after_review'] as const)(
    'waits for the first manual review when the owner takes back a clean draft (%s)',
    async (permission) => {
      await pr.change({ isDraft: true });
      await report();
      await pr.assess({ outcome: 'approve', reason: 'Everything is settled.' });
      await pr.world.env.client.request('reviews.setPermission', {
        sessionId: pr.world.session.id,
        permission,
      });
      await pr.change({ isDraft: false });
      expect((await pr.world.view()).approval?.waitsOn).toBe('review');
      expect(await phases()).toContainEqual(['Review the pull request', 'waiting']);
    },
  );

  it('skips the wait for a clean approval and checks again after a push', async () => {
    await report();
    await pr.assess({ outcome: 'approve', reason: 'Nothing is wrong.' });
    expect(await phases()).toEqual([
      ['Review the pull request', 'done'],
      ['Approve the pull request', 'done'],
    ]);
    await pr.push('one\nTHREE\nthree\n');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    await pr.propose('Keep the second line lower case.');
    await pr.assess({ outcome: 'wait' });
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
  });
});

describe('the phases of an automatic review of your own pull request', manyGitCommands, () => {
  const pr = autoreview({ isOwn: true });
  const { report, phases } = reports(pr.world);

  it.each(['clean', 'with a round'])(
    'follows new feedback after the owner takes over a finished self-review (%s)',
    async (history) => {
      const { world } = pr;
      const { daemon, client } = world.env;
      const sessionId = world.session.id;
      await report();
      const sentRound = history === 'with a round';
      if (sentRound) {
        await pr.propose('Handle an empty row.');
        await pr.assess({ outcome: 'wait', reason: 'Empty rows still fail.' });
        await pr.push('one\nFIXED\nthree\n');
      }
      await pr.comment('IC_1', 'sam', 'Thanks for the export.');
      await pr.assess({
        outcome: 'approve',
        reason: 'Empty rows work.',
        concerns: sentRound ? [world.decide('T_1')] : [],
      });
      const project = await client.request('projects.create', {
        name: 'Export',
        fromSessionId: sessionId,
      });
      const step = () =>
        daemon.projects.get(project.id).steps.find(({ title }) => title === 'Review changes')!;
      const sent = world.sends().length;
      await client.request('reviews.setPermission', { sessionId, permission: 'ask' });
      await pr.read();
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      expect(world.sends()).toHaveLength(sent);
      const question = 'What about the headings?';
      await pr.addThread('T_2', 'pat', question);
      expect(await phases()).toContainEqual(['Review changes', 'doing']);
      expect(step().state).toBe('doing');
      expect(world.sends().at(-1)).toContain(question);
      await pr.assess({ outcome: 'approve', reason: 'The headings are present.' });
      expect(await phases()).toContainEqual(['Review changes', 'done']);
      expect(step().state).toBe('done');
      expect(world.sends()).toHaveLength(sent + 1);
    },
  );

  it('rechecks a dismissed change request with text while another request remains open', async () => {
    await report();
    const { world } = pr;
    await pr.assess({ outcome: 'approve', reason: 'The export works.' });
    const request = (id: string, login: string) => ({
      ...world.ownReview(id, 'CHANGES_REQUESTED', world.env.repo.head, new Date().toISOString()),
      viewerDidAuthor: false,
      author: { login, __typename: 'User' },
      body: `Address the issue from ${login}.`,
    });
    const sam = request('R_1', 'sam');
    const pat = request('R_2', 'pat');
    const update = (state: string) =>
      pr.change({
        reviews: { nodes: [{ ...sam, state }, pat] },
        reviewDecision: 'CHANGES_REQUESTED',
      });
    await update('CHANGES_REQUESTED');
    await pr.assess({ outcome: 'wait', reason: 'Address Sam’s request.' });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    const sent = world.sends().length;
    await update('DISMISSED');
    expect(world.sends().at(-1)).toContain('dismissed the change request in review R_1');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    await update('DISMISSED');
    expect(world.sends()).toHaveLength(sent + 1);
  });

  it('finishes after the fix without asking the author to approve', async () => {
    await report();
    await pr.propose('Handle an empty row.');
    await pr.assess({ outcome: 'wait', reason: 'Empty rows still fail.' });
    expect(await phases()).toContainEqual(['Review changes', 'waiting']);
    await pr.push('one\nFIXED\nthree\n');
    expect(await phases()).toContainEqual(['Review changes', 'doing']);
    await pr.assess({
      outcome: 'approve',
      reason: 'Empty rows work.',
      concerns: [pr.world.decide('T_1')],
    });
    expect(await phases()).toEqual([
      ['Review the pull request', 'done'],
      ['Review changes', 'done'],
    ]);
  });
});
