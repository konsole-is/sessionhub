import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview, LABEL } from '../../test/autoreview.ts';

describe('autoreview on the owner’s own pull request', manyGitCommands, () => {
  const pr = autoreview({ isOwn: true });
  const { decide, sends, view } = pr.world;
  const alerts = () => pr.world.alerts;
  const wait = { outcome: 'wait' as const, reason: 'Waiting for fixes.' };
  const finish = { outcome: 'approve' as const, reason: 'Every concern is settled.' };
  const reply = (id: string, text: string) =>
    decide(id, { decision: 'waiting', note: 'Still missing.', suggested_reply: text });
  const replies = () => pr.submitted().flatMap((review) => review.replies.map(({ body }) => body));

  it('posts comments as a labelled Comment review and never promises an approval', async () => {
    expect(sends().at(-1)).toContain('comment, follow the fixes and finish when nothing is left.');
    expect(sends().at(-1)).toContain('GitHub accepts no approval');
    expect(sends().at(-1)).toContain('Finish the review when every concern is settled');
    expect(sends().at(-1)).not.toContain('Approve when every concern is settled');

    await pr.propose('Check the error path.', ['Add a regression test.']);
    await pr.assess(wait);

    expect(pr.submitted()).toHaveLength(1);
    expect(pr.submitted()[0]).toMatchObject({
      event: 'comment',
      body: `${LABEL}Add a regression test.`,
      threads: [{ path: 'changed.txt', line: 2, body: `${LABEL}Check the error path.` }],
    });
    expect(alerts()).toEqual([]);
    expect(pr.points()).toHaveLength(1);
  });

  it('starts a new round on an owner or auto-fix reply, and ignores autoreview text', async () => {
    await pr.propose('Use a constant.');
    await pr.assess(wait);
    const afterFirst = sends().length;

    // A poll after autoreview posted its own labelled comment must not trigger a new round.
    await pr.read();
    expect(sends()).toHaveLength(afterFirst);

    // An auto-fix reply from the owner's account starts a new round.
    await pr.say('T_1', 'owner', '[Claude]\n\nExtracted the constant in the next commit.');
    expect(sends()).toHaveLength(afterFirst + 1);
    expect(sends().at(-1)).toContain('owner (autoreview):');
    expect(sends().at(-1)).toContain('owner (the author): [Claude]');

    await pr.assess({ ...wait, concerns: [reply('T_1', 'Still missing the second call site.')] });
    expect(replies()).toEqual([`${LABEL}Still missing the second call site.`]);
    const afterReply = sends().length;

    // Autoreview's own reply must not start another round.
    await pr.read();
    expect(sends()).toHaveLength(afterReply);

    // A plain reply from the owner's account starts a new round.
    await pr.say('T_1', 'owner', 'Updated both sites now.');
    expect(sends()).toHaveLength(afterReply + 1);
  });

  it('ignores non-autoreview threads started by the owner and treats PR comments as author text', async () => {
    await pr.addThread('T_OWN', 'owner', 'Note to self while drafting.');
    await pr.propose('Handle empty input.');
    await pr.assess(wait);

    const current = await view();
    expect(current.concerns!.map(({ id }) => id)).toEqual(['T_2']);

    const beforeComment = sends().length;
    await pr.comment('IC_1', 'owner', '[Claude]\n\nShould empty input throw or return null?');
    expect(sends()).toHaveLength(beforeComment + 1);
    expect(sends().at(-1)).toContain('owner commented on the whole pull request');

    await pr.assess({
      ...wait,
      concerns: [decide('T_2', { decision: 'waiting' })],
      replies: [{ comment_id: 'IC_1', body: 'Return null.' }],
    });
    expect(pr.submitted().at(-1)).toMatchObject({
      event: 'comment',
      body: `${LABEL}> @owner: [Claude] Should empty input throw or return null?\n\nReturn null.`,
    });
  });

  it('resolves settled threads, sends no approval, notifies once, and posts later issues as Comment', async () => {
    await pr.propose('Fix the boundary check.');
    await pr.assess(wait);
    expect(pr.submitted()).toHaveLength(1);

    await pr.push('one\nFIXED\nthree\n');
    await pr.assess({ ...finish, concerns: [decide('T_1')] });

    expect(pr.resolves()).toEqual(['resolve T_1']);
    expect(pr.submitted().map(({ event }) => event)).toEqual(['comment']);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Every concern is settled.',
      advice: 'approve',
    });

    // Polling again must not send a duplicate notification.
    await pr.read();
    expect(alerts()).toHaveLength(1);

    // A later push with a new problem sends a Comment review, never request_changes.
    await pr.push('one\nBROKEN\nthree\n');
    await pr.propose('This regressed the boundary check.');
    await pr.assess({ ...wait, concerns: [decide('T_1')] });
    expect(pr.submitted().map(({ event }) => event)).toEqual(['comment', 'comment']);

    // Fixing the new problem settles and resolves it, and notifies once for the new head.
    await pr.push('one\nFIXED_AGAIN\nthree\n');
    await pr.assess({
      outcome: 'approve',
      reason: 'Regression is fixed.',
      concerns: [decide('T_1'), decide('T_2')],
    });
    expect(pr.resolves()).toEqual(['resolve T_1', 'resolve T_2']);
    expect(pr.submitted().map(({ event }) => event)).toEqual(['comment', 'comment']);
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Regression is fixed.',
    });
  });

  it('notifies once when finished on a draft own pull request', async () => {
    await pr.change({ isDraft: true });
    await pr.assess({ outcome: 'approve', reason: 'Draft looks solid.' });
    expect(pr.submitted()).toEqual([]);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Draft looks solid.',
    });
  });

  it('reopens an autoreview thread resolved prematurely by auto-fix or the owner', async () => {
    await pr.propose('Validate the timeout.');
    await pr.assess(wait);
    pr.write('T_1', 'owner', '[Claude]\n\nDone.');
    await pr.resolve('T_1', 'owner');

    expect(sends().at(-1)).toContain('resolved by owner (the author)');
    await expect(
      pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'waiting' })] }),
    ).rejects.toThrow('suggested_reply');

    await pr.assess({ ...wait, concerns: [reply('T_1', 'Negative timeouts still pass.')] });
    expect(replies()).toEqual([`${LABEL}Negative timeouts still pass.`]);
    expect(pr.resolves()).toEqual(['unresolve T_1']);
  });

  it('stops a loop between autoreview and auto-fix after three replies', async () => {
    await pr.propose('Use strict parsing.');
    await pr.assess(wait);
    for (let index = 1; index <= 3; index += 1) {
      await pr.say('T_1', 'owner', `[Claude]\n\nAttempt ${index}.`);
      await pr.assess({ ...wait, concerns: [reply('T_1', `Still missing ${index}.`)] });
    }
    expect(replies()).toHaveLength(3);
    expect(alerts()).toEqual([]);

    await pr.say('T_1', 'owner', '[Claude]\n\nAttempt 4.');
    const answer = await pr.assess({ ...wait, concerns: [reply('T_1', 'Still missing 4.')] });
    expect(replies()).toHaveLength(3);
    expect(answer).toContain('three replies');
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.review!.concerns).toEqual(['T_1']);
    expect(await pr.concern('T_1')).toMatchObject({
      group: 'needs_you',
      suggestedReply: 'Still missing 4.',
    });

    // Answering in chat resets the limit so the agent can reply again.
    await pr.assess({
      ...wait,
      concerns: [reply('T_1', 'Owner confirmed strict parsing.')],
      owner_answered: ['T_1'],
    });
    expect(replies()).toHaveLength(4);
    expect(replies().at(-1)).toBe(`${LABEL}Owner confirmed strict parsing.`);
  });

  it('stops PR-level comment loops between autoreview and auto-fix after three replies', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);
    for (let index = 1; index <= 4; index += 1) {
      await pr.comment(`IC_${index}`, 'owner', `[Claude]\n\nQuestion ${index}?`);
      await pr.assess({
        ...wait,
        concerns: [decide('T_1', { decision: 'waiting' })],
        replies: [{ comment_id: `IC_${index}`, body: `Answer ${index}.` }],
      });
    }
    expect(pr.submitted()).toHaveLength(4);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ advice: 'ask_owner' });
  });

  it('stops at once when the owner takes over', async () => {
    await pr.propose('Check bounds.');
    await pr.assess(wait);
    expect(pr.submitted()).toHaveLength(1);

    await pr.say('T_1', 'owner', '[Claude]\n\nFixed.');
    await pr.world.assess({ ...wait, concerns: [reply('T_1', 'Still missing a test.')] });
    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'ask',
    });
    await pr.settle();
    expect(pr.submitted()).toHaveLength(1);
    expect(pr.resolves()).toEqual([]);
    expect((await pr.concern('T_1')).suggestedReply).toBe('Still missing a test.');
  });

  it('treats owner replies from the Reviews tab as reviewer replies and resets the 3-reply limit', async () => {
    await pr.propose('Use strict parsing.');
    await pr.assess(wait);
    for (let index = 1; index <= 3; index += 1) {
      await pr.say('T_1', 'owner', `[Claude]\n\nAttempt ${index}.`);
      await pr.assess({ ...wait, concerns: [reply('T_1', `Still missing ${index}.`)] });
    }
    await pr.say('T_1', 'owner', '[Claude]\n\nAttempt 4.');
    await pr.assess({ ...wait, concerns: [reply('T_1', 'Still missing 4.')] });
    expect(replies()).toHaveLength(3);

    // Owner clicks "Post on GitHub" from the Reviews tab (unlabelled reply).
    await pr.world.env.client.request('reviews.reply', {
      sessionId: pr.world.session.id,
      target: { kind: 'thread', threadId: 'T_1' },
      body: 'Please enforce strict mode.',
    });
    const stored = pr.world.record().hostThreads.find((t) => t.id === 'T_1')!;
    const posted = stored.comments.at(-1)!;
    await pr.syncReply('T_1', posted.id, posted.body);
    expect(sends().at(-1)).toContain('The owner replied in the thread T_1');
    expect(sends().at(-1)).toContain('owner (the owner): Please enforce strict mode.');

    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'waiting', note: 'Owner wants strict mode.' })],
    });
    await pr.say('T_1', 'owner', '[Claude]\n\nDone now?');
    await pr.assess({ ...wait, concerns: [reply('T_1', 'Missing the fallback test.')] });
    expect(replies()).toHaveLength(4);
    expect(replies().at(-1)).toBe(`${LABEL}Missing the fallback test.`);
  });

  it('keeps manual concerns submitted after Take over and preserves assessments despite prior author reviews', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);
    await pr.addAuthorReview('R_AUTHOR', 'Context notes from the author.');
    await pr.world.assess({
      outcome: 'ask_owner',
      reason: 'Need owner decision.',
      concerns: [decide('T_1', { decision: 'waiting', answers: ['R_AUTHOR'] })],
    });

    // Taking over with a prior GitHub author review must not clear the assessment.
    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'ask',
    });
    await pr.read();
    expect(pr.world.record().following.assessment?.outcome).toBe('ask_owner');

    // Submitting a manual review via reviews.submit after Take over keeps its thread as a concern.
    const head = pr.world.record().head;
    const base = pr.world.record().base;
    await pr.world.env.client.request('reviews.addDraft', {
      sessionId: pr.world.session.id,
      path: 'changed.txt',
      fromLine: null,
      toLine: 2,
      head,
      body: 'Fix the null check.',
      origin: 'you',
    });
    await pr.world.env.client.request('reviews.submit', {
      sessionId: pr.world.session.id,
      event: 'comment',
      body: '',
      head,
      base,
    });
    await pr.read();
    const concernIds = (await view()).concerns!.map(({ id }) => id);
    expect(concernIds).toEqual(['T_1', 'T_2']);
  });

  it('does not label a collaborator resolver as the author and notifies again after a second finish on the same head', async () => {
    await pr.propose('Check edge case.');
    await pr.assess(wait);
    await pr.resolve('T_1', 'bob');
    expect(sends().at(-1)).toContain('resolved by bob');
    expect(sends().at(-1)).not.toContain('bob (the author)');

    await pr.assess({ ...finish, concerns: [decide('T_1')] });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ title: 'acme/widgets #1: Review finished' });

    // Without pushing a new commit, an author comment triggers a new concern and a second finish.
    await pr.comment('IC_SAME', 'owner', 'Also check line 2.');
    await pr.propose('Handle empty string too.');
    await pr.assess({ ...wait, concerns: [decide('T_1')] });
    await pr.say('T_2', 'owner', 'Already handled by caller.');
    await pr.assess({
      outcome: 'approve',
      reason: 'Second round settled on same head.',
      concerns: [decide('T_1'), decide('T_2')],
    });
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Second round settled on same head.',
    });
  });

  it('includes an existing author review body in the first message when autoreview starts', async () => {
    pr.world.setFollowing({ heard: null, askedAt: null, owedSince: Date.now() });
    await pr.addAuthorReview('R_BEFORE', 'Author context written before autoreview.');
    expect(sends().at(-1)).toContain('Author context written before autoreview.');
  });

  it('includes owner replies to a point concern in the follow-up message', async () => {
    await pr.propose(null, ['Add a regression test.']);
    await pr.assess(wait);
    const [point] = pr.points();
    expect(point).toBeDefined();

    await pr.world.env.client.request('reviews.reply', {
      sessionId: pr.world.session.id,
      target: { kind: 'point', id: point!.id },
      body: 'Unit tests only, skip integration.',
    });
    const posted = pr.world.record().hostData.comments.at(-1)!;
    await pr.syncComment(posted.id, posted.body);
    expect(sends().at(-1)).toContain(`The owner replied about the concern ${point!.id}`);
    expect(sends().at(-1)).toContain('owner (the owner):');
    expect(sends().at(-1)).toContain('Unit tests only, skip integration.');
  });

  it('notifies once when finishing with a reply even after the host replaces submittedAt', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);
    await pr.say('T_1', 'owner', '[Claude]\n\nFixed it.');
    await pr.assess({
      outcome: 'approve',
      reason: 'All settled after fix.',
      concerns: [decide('T_1', { decision: 'settled', suggested_reply: 'Looks good now.' })],
    });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'All settled after fix.',
    });

    // Polling again with GitHub's second-precision timestamp must not notify a second time.
    await pr.read();
    expect(alerts()).toHaveLength(1);
  });

  it('attributes submitted thread replies by review id across edits and identical author text', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);
    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'ask',
    });
    const head = pr.world.record().head;
    const base = pr.world.record().base;
    await pr.world.env.client.request('reviews.addDraft', {
      sessionId: pr.world.session.id,
      replyTo: 'T_1',
      body: 'Please also guard undefined.',
      origin: 'you',
    });
    await pr.world.env.client.request('reviews.submit', {
      sessionId: pr.world.session.id,
      event: 'comment',
      body: '',
      head,
      base,
    });
    await pr.read();
    expect((await pr.concern('T_1')).group).toBe('waiting');

    // Editing the submitted reply on GitHub must keep it attributed to the reviewer side.
    const submittedId = pr.world
      .record()
      .hostThreads.find((t) => t.id === 'T_1')!
      .comments.at(-1)!.id;
    await pr.editReply('T_1', submittedId, 'Please also guard undefined and empty string.');
    expect((await pr.concern('T_1')).group).toBe('waiting');

    // Re-enable autoreview and hit the 3-reply limit; an author posting the exact same text
    // as the submitted reply must still count as an author answer and must not reset the limit.
    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'autoreview',
    });
    await vi.waitFor(() => expect(pr.world.record().following.heard).not.toBeNull());
    await pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'waiting' })] });
    for (let round = 1; round <= 3; round += 1) {
      await pr.say('T_1', 'owner', `[Claude]\n\nAttempt ${round}.`);
      await pr.assess({ ...wait, concerns: [reply('T_1', `Autoreview reply ${round}.`)] });
    }
    await pr.say('T_1', 'owner', 'Please also guard undefined and empty string.');
    expect(sends().at(-1)).toContain('answered in the thread T_1');
    expect(sends().at(-1)).not.toContain('The owner replied in the thread T_1');
    await pr.assess({ ...wait, concerns: [reply('T_1', 'Would be reply 4.')] });
    expect(pr.submitted()).toHaveLength(5);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ review: { concerns: ['T_1'] } });
  });

  it('tracks owner thread resolves separately from in-app settle and follow-up replies', async () => {
    await pr.propose('Check error handling.');
    await pr.assess(wait);

    // Owner resolves T_1 from sessionhub, then posts a follow-up reply with settle=false.
    await pr.world.env.client.request('reviews.resolveThread', {
      sessionId: pr.world.session.id,
      threadId: 'T_1',
      resolved: true,
    });
    await pr.world.env.client.request('reviews.reply', {
      sessionId: pr.world.session.id,
      target: { kind: 'thread', threadId: 'T_1' },
      body: 'Follow-up note for later.',
    });
    const posted = pr.world
      .record()
      .hostThreads.find((t) => t.id === 'T_1')!
      .comments.at(-1)!;
    await pr.syncReply('T_1', posted.id, posted.body);
    expect(sends().at(-1)).toContain('resolved by owner (the owner)');
    // Agent can mark waiting without suggested_reply because the owner (not the author) resolved it.
    await pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'waiting' })] });
    expect(pr.resolves()).toEqual(['resolve T_1']);

    // Conversely, if the author resolves T_2 and the owner settles in-app, a later author reply still reopens it.
    await pr.push('one\nSECOND\nthree\n');
    await pr.propose('Guard the second path.');
    await pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'settled' })] });
    await pr.resolve('T_2', 'owner');
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'settled' }), decide('T_2', { decision: 'ask_owner' })],
    });
    await pr.world.env.client.request('reviews.settle', {
      sessionId: pr.world.session.id,
      id: 'T_2',
      settled: true,
    });
    await pr.say('T_2', 'owner', '[Claude]\n\nActually reverted this.');
    expect(sends().at(-1)).toContain('resolved by owner (the author)');
    await pr.assess({
      ...wait,
      concerns: [reply('T_2', 'Please keep the guard.')],
    });
    expect(pr.resolves()).toEqual(['resolve T_1', 'unresolve T_2']);
  });

  it('waits for pendingReview cleanup before notifying Review finished', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);
    await pr.say('T_1', 'owner', '[Claude]\n\nFixed it.');

    // Simulate a leftover pending review before the finishing reply round goes out.
    pr.world.env.host.pendingTexts = [`${LABEL}Looks good now.`];
    await pr.read();
    pr.world.setFollowing({ leftTexts: [`${LABEL}Looks good now.`] });
    await pr.world.assess({
      outcome: 'approve',
      reason: 'All settled after fix.',
      concerns: [decide('T_1', { decision: 'settled', suggested_reply: 'Looks good now.' })],
    });
    expect(alerts()).toEqual([]);

    // Once the pending review is cleared and the closing reply round goes out, notify once.
    await pr.settle();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'All settled after fix.',
    });
  });

  it('still notifies Review finished when an unrelated pending review exists and nothing waits to post', async () => {
    await pr.change({ ownPending: { totalCount: 1 } });
    await pr.assess({ outcome: 'approve', reason: 'Nothing left to change.' });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Nothing left to change.',
    });
  });

  it('reviews the whole PR when enabling autoreview after polling a pre-existing author review', async () => {
    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'ask',
    });
    pr.world.setFollowing({
      ownReviews: ['R_EARLIER'],
      reviewedCode: 'stale',
      reviewedBaseRef: 'dev',
    });
    await pr.addAuthorReview('R_AUTHOR', 'Addressed earlier notes.');
    expect(pr.world.record().coveredReview).toBe('R_AUTHOR');

    await pr.world.env.client.request('reviews.setPermission', {
      sessionId: pr.world.session.id,
      permission: 'autoreview',
    });
    await vi.waitFor(() => expect(pr.world.record().following.heard).not.toBeNull());
    expect(pr.world.record().reviewedHead).toBeNull();
    expect(pr.world.record().coveredReview).toBeNull();
    expect(pr.world.record().following.reviewedBaseRef).toBeNull();
    expect(pr.world.record().following.reviewedCode).toBe(pr.world.record().following.code);
    expect(sends().at(-1)).toContain('Go through all of its changes');
    expect(sends().at(-1)).toContain('Addressed earlier notes.');
    expect(sends().at(-1)).not.toContain('Read these comments of the owner');
    expect(sends().at(-1)).not.toContain('The base branch changed');
  });

  it('wakes the agent when the owner posts PR-level replies via reviews.reply on an own PR', async () => {
    await pr.propose('Check nullability.');
    await pr.assess(wait);

    // A general PR note posted from Reviews triggers an own-comment follow-up event.
    await pr.world.env.client.request('reviews.reply', {
      sessionId: pr.world.session.id,
      target: { kind: 'pullRequest' },
      body: 'Also verify the retry backoff path.',
    });
    const note = pr.world.record().hostData.comments.at(-1)!;
    await pr.syncComment(note.id, note.body);
    expect(sends().at(-1)).toContain('Read these comments of the owner');
    expect(sends().at(-1)).toContain('Also verify the retry backoff path.');
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'waiting' })],
      comments: [{ id: note.id, points: [] }],
    });

    // Replying to an author PR comment from Reviews also triggers an own-comment follow-up event.
    await pr.comment('IC_AUTHOR', 'owner', 'I kept the fallback path simple.');
    await pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'waiting' })] });
    await pr.world.env.client.request('reviews.reply', {
      sessionId: pr.world.session.id,
      target: { kind: 'comment', commentId: 'IC_AUTHOR' },
      body: 'Keep the fallback, just add a test for it.',
    });
    const answer = pr.world.record().hostData.comments.at(-1)!;
    await pr.syncComment(answer.id, answer.body);
    expect(sends().at(-1)).toContain('Read these comments of the owner');
    expect(sends().at(-1)).toContain('Keep the fallback, just add a test for it.');
    expect((await pr.world.view()).unreadComments).toEqual([answer.id]);
  });

  it('notifies Review finished again when a chat answer settles a reopened concern without another review', async () => {
    await pr.propose('Check edge case.');
    await pr.assess(wait);
    await pr.say('T_1', 'owner', '[Claude]\n\nHandled it.');
    await pr.assess({ ...finish, concerns: [decide('T_1', { decision: 'settled' })] });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ title: 'acme/widgets #1: Review finished' });

    // An author follow-up reopens T_1 on the same head, and a chat answer settles it with no outgoing review.
    await pr.say('T_1', 'owner', 'Should we also log a warning here?');
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'ask_owner', note: 'Owner preference on logging.' })],
    });
    expect(alerts()).toHaveLength(2);
    await pr.assess({
      outcome: 'approve',
      reason: 'Owner confirmed no warning is needed.',
      concerns: [decide('T_1', { decision: 'settled', note: 'No warning needed.' })],
      owner_answered: ['T_1'],
    });
    expect(alerts()).toHaveLength(3);
    expect(alerts()[2]).toMatchObject({
      title: 'acme/widgets #1: Review finished',
      body: 'Owner confirmed no warning is needed.',
    });

    // Repeated polls after the second finish stay idempotent.
    await pr.read();
    expect(alerts()).toHaveLength(3);
  });
});
