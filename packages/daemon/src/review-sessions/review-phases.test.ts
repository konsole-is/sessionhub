import { describe, expect, it } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview } from '../../test/autoreview.ts';
import { followedReview } from '../../test/followed-review.ts';
import { MAY_HAVE_PUBLISHED_TEXT } from '../hosts/code-host.ts';

function reports(world: ReturnType<typeof followedReview>) {
  const caller = () => ({ sessionEnv: world.session.id, parentPid: 0 });
  const report = (summary = 'The export skips empty rows.') =>
    world.env.daemon.mcp.call(caller(), 'report_status', {
      summary,
      phases: [{ title: 'Review #1', state: 'doing' }],
    });
  const status = async () => {
    const overview = await world.env.client.request('overview.get', {
      sessionId: world.session.id,
    });
    return overview.status!;
  };
  const phases = async () => (await status()).phases.map(({ title, state }) => [title, state]);
  const read = async () => JSON.parse(await world.env.daemon.mcp.call(caller(), 'read_status', {}));
  return { report, status, phases, read };
}

describe('the phases of a review session', manyGitCommands, () => {
  const world = followedReview();
  const { asked, assess, comment, decide, poll, thread } = world;
  const { report, status, phases, read } = reports(world);

  it('updates the overview when the owner submits feedback from the app', async () => {
    const { client } = world.env;
    const sessionId = world.session.id;
    await client.request('mcp.call', {
      caller: { sessionEnv: sessionId, parentPid: 0 },
      tool: 'report_status',
      args: { summary: 'The export skips empty rows.' },
    });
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
    expect(await phases()).toContainEqual(['Wait for the author', 'doing']);
    expect(changed).toContain('overview');
  });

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

  it('does not ask the owner to approve their own pull request', async () => {
    world.env.daemon.store.updateReview(world.session.id, { isOwn: true });
    await report();
    expect(await phases()).toEqual([['Review the pull request', 'doing']]);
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
});

describe('the phases of autoreview', manyGitCommands, () => {
  const pr = autoreview();
  const { report, phases } = reports(pr.world);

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
