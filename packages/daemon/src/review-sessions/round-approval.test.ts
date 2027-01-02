import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcError } from '@sessionhub/protocol';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview, LABEL } from '../../test/autoreview.ts';
import { PENDING_LEFT_TEXT, PENDING_REVIEW_TEXT } from '../hosts/code-host.ts';

describe('autoreview after an approval', manyGitCommands, () => {
  const pr = autoreview();
  const { decide, view } = pr.world;
  const wait = { outcome: 'wait' as const, reason: 'The retry never ends.' };
  const approve = { outcome: 'approve' as const, reason: 'Nothing is wrong.' };
  const open = { decision: 'waiting' as const, note: 'It is still wrong.' };
  const events = () => pr.submitted().map(({ event }) => event);
  const titles = () => pr.world.alerts.map(({ title }) => title);

  // The host does not ask for an approval of the last push.
  beforeEach(() => pr.change({ reviewDecision: 'APPROVED' }));

  it('takes it back when a later commit has a problem, and approves again after the fix', async () => {
    await pr.assess(approve);
    await pr.push('one\nTHREE\nthree\n');
    await pr.propose('This never ends.');
    await pr.assess(wait);
    expect(events()).toEqual(['approve', 'request_changes']);
    expect(titles()).toEqual([
      expect.stringContaining('Approved for you'),
      expect.stringContaining('Approval taken back'),
    ]);
    expect(pr.world.alerts[1]!.body).toBe('The retry never ends.');
    await pr.read();
    expect(titles()).toHaveLength(2);
    expect((await view()).approval!.waitsOn).toBe('concerns');
    await pr.push('one\nFOUR\nthree\n');
    await pr.assess({ ...approve, concerns: [decide('T_1')] });
    expect(events()).toEqual(['approve', 'request_changes', 'approve']);
    expect(pr.submitted().at(-1)!.body).toBe(`${LABEL}Approved. Every discussion is settled.`);
  });

  it('comments only when the approval no longer stands', async () => {
    await pr.assess(approve);
    await pr.push('one\nTHREE\nthree\n');
    await pr.propose('This never ends.');
    await pr.assess(wait);
    await pr.push('one\nFOUR\nthree\n');
    await pr.propose('And this?');
    await pr.assess({ ...wait, concerns: [decide('T_1')] });
    expect(events()).toEqual(['approve', 'request_changes', 'comment']);
    expect(titles()).toHaveLength(2);
  });

  it('takes it back when a push breaks what the agent settled', async () => {
    await pr.propose('Why?');
    await pr.assess(wait);
    await pr.push('one\nTHREE\nthree\n');
    await pr.assess({ ...approve, concerns: [decide('T_1')] });
    expect(events()).toEqual(['comment', 'approve']);
    await pr.push('one\nTWO\nthree\n');
    await pr.assess({
      ...wait,
      concerns: [
        decide('T_1', {
          decision: 'waiting',
          note: 'The push brought it back.',
          suggested_reply: 'It is back.',
        }),
      ],
    });
    expect(events()).toEqual(['comment', 'approve', 'request_changes']);
    expect(pr.submitted().at(-1)!.replies).toEqual([
      { threadId: 'T_1', body: `${LABEL}It is back.` },
    ]);
    expect(pr.resolves()).toEqual(['resolve T_1', 'unresolve T_1']);
    expect((await pr.concern('T_1')).group).toBe('waiting');
    expect((await view()).approval!.waitsOn).toBe('concerns');
  });

  it('takes it back also when the author answered before the agent settled it', async () => {
    await pr.propose('Why?', ['Please add a test.']);
    await pr.assess(wait);
    const [test] = pr.points();
    await pr.say('T_1', 'mona', 'Because.');
    await pr.assess({ ...wait, concerns: [decide('T_1'), decide(test!.id, open)] });
    await pr.comment('W_1', 'mona', 'The test is there.');
    await pr.assess({ ...approve, concerns: [decide(test!.id, { answers: ['W_1'] })] });
    expect(events()).toEqual(['comment', 'approve']);
    await pr.push('one\nTHREE\nthree\n');
    await pr.assess({
      ...wait,
      concerns: [
        decide('T_1'),
        decide(test!.id, { ...open, answers: ['W_1'], suggested_reply: 'It is gone again.' }),
      ],
    });
    expect(events()).toEqual(['comment', 'approve', 'request_changes']);
    expect(pr.submitted().at(-1)!.body).toContain('It is gone again.');
  });

  it('takes it back also in a thread that the author answered', async () => {
    await pr.propose('Why?');
    await pr.assess(wait);
    await pr.say('T_1', 'mona', 'Fixed.');
    await pr.assess({ ...approve, concerns: [decide('T_1')] });
    await pr.push('one\nTHREE\nthree\n');
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { ...open, suggested_reply: 'It is back.' })],
    });
    expect(events()).toEqual(['comment', 'approve', 'request_changes']);
  });

  it('keeps it when the author only asks something', async () => {
    await pr.propose('Why?');
    await pr.assess(wait);
    await pr.say('T_1', 'mona', 'Because.');
    await pr.assess({ ...approve, concerns: [decide('T_1')] });
    await pr.say('T_1', 'mona', 'Do you want a comment there?');
    await pr.assess({
      ...wait,
      concerns: [
        decide('T_1', { decision: 'waiting', note: 'They ask.', suggested_reply: 'Yes, please.' }),
      ],
    });
    expect(events()).toEqual(['comment', 'approve', 'comment']);
    expect((await view()).approval!.waitsOn).toBe('concerns');
    await pr.say('T_1', 'mona', 'Done.');
    await pr.assess({ ...approve, concerns: [decide('T_1')] });
    expect(events()).toEqual(['comment', 'approve', 'comment']);
    expect((await view()).approval!.waitsOn).toBe('approved');
  });

  it('keeps an approval of the owner, and tells them about the problem', async () => {
    await pr.approveAsOwner();
    await pr.push('one\nTHREE\nthree\n');
    await pr.propose('This never ends.');
    await pr.assess(wait);
    expect(events()).toEqual(['comment']);
    expect(titles()).toEqual([expect.stringContaining('A problem after your approval')]);
  });
});

describe('autoreview after an interrupted write', manyGitCommands, () => {
  const pr = autoreview();
  const { decide } = pr.world;
  const host = () => pr.world.env.host;
  const wait = { outcome: 'wait' as const, reason: 'The author must answer.' };
  /** The next review of the agent fails with `error`, and the host then has `texts` pending. */
  const failWith = (error: RpcError, texts: string[]) =>
    vi.spyOn(host(), 'submitReview').mockImplementationOnce(async ({ beforeWrite }) => {
      await beforeWrite?.();
      host().pendingTexts = texts;
      throw error;
    });
  /** The reply of the agent stays on the host in a review that nobody submitted. */
  const interrupt = async (
    texts: string[],
    error = new RpcError(PENDING_LEFT_TEXT, 'unavailable'),
  ) => {
    await pr.propose('Why?');
    await pr.assess(wait);
    await pr.say('T_1', 'mona', 'Because.');
    failWith(error, texts);
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'waiting', suggested_reply: 'That is no reason.' })],
    });
    await pr.settle();
  };

  it('removes what it left on the host, and sends the review again', async () => {
    await interrupt([`${LABEL}That is no reason.`]);
    await vi.waitFor(() => expect(pr.submitted()).toHaveLength(2));
    expect(host().pendingTexts).toBeNull();
    expect(pr.submitted()[1]!.replies).toHaveLength(1);
    expect(pr.world.alerts).toEqual([]);
  });

  const left = new RpcError(PENDING_LEFT_TEXT, 'unavailable');
  const kept = new RpcError(PENDING_REVIEW_TEXT, 'pending_review');
  it.each([
    ['another text after an interrupted write', 'My own words.', left],
    ['another text before it was published', 'My own words.', kept],
    ['a copy of its text', `${LABEL}That is no reason.`, kept],
  ])('keeps a review that got %s, and tells the owner', async (_, text, error) => {
    await interrupt([`${LABEL}That is no reason.`, text], error);
    expect(host().pendingTexts).toHaveLength(2);
    expect(pr.submitted()).toHaveLength(1);
    await vi.waitFor(() => expect(pr.world.alerts).toHaveLength(1));
    expect(pr.world.alerts[0]).toMatchObject({ advice: 'finish_review' });
  });

  it('keeps a review that the owner started just before, and waits for it', async () => {
    failWith(new RpcError(PENDING_REVIEW_TEXT, 'pending_review'), ['My own words.']);
    await pr.propose('Why?');
    await pr.assess(wait);
    await pr.settle();
    expect(host().pendingTexts).toEqual(['My own words.']);
    expect(pr.submitted()).toEqual([]);
    host().pendingTexts = null;
    await pr.settle();
    expect(pr.submitted()).toHaveLength(1);
  });
});
