import { describe, expect, it } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview, LABEL } from '../../test/autoreview.ts';

describe('what the owner hears of autoreview', manyGitCommands, () => {
  const pr = autoreview();
  const { decide } = pr.world;
  const alerts = () => pr.world.alerts;
  const wait = { outcome: 'wait' as const, reason: 'The author must answer.' };
  const reply = (id: string, text: string) =>
    decide(id, { decision: 'waiting', note: 'It is still wrong.', suggested_reply: text });
  const replies = () => pr.submitted().flatMap((review) => review.replies.map(({ body }) => body));
  /** The agent comments on a line, and the author refuses `count` replies in the thread T_1. */
  const argue = async (count: number) => {
    await pr.propose('Why?');
    await pr.assess(wait);
    for (let index = 1; index <= count; index += 1) {
      await pr.say('T_1', 'mona', `No, ${index}.`);
      await pr.assess({ ...wait, concerns: [reply('T_1', `Yes, ${index}.`)] });
    }
  };

  it('is nothing after the first comments', async () => {
    await argue(0);
    expect(alerts()).toEqual([]);
  });

  describe('after a review request', () => {
    const silent = decide('T_1', { decision: 'waiting' });
    /** The author answers in T_1 and then requests a review, and the agent gets a message of each. */
    const requested = async () => {
      await argue(0);
      await pr.say('T_1', 'mona', 'Done.');
      await pr.assess({ ...wait, concerns: [silent] });
      await pr.request();
    };

    it('is nothing when the agent answers it', async () => {
      await requested();
      await pr.assess({ ...wait, concerns: [reply('T_1', 'Not all of it.')] });
      await pr.settle();
      expect(replies()).toEqual([`${LABEL}Not all of it.`]);
      expect(alerts()).toEqual([]);
    });

    it('is nothing when the agent proposes another comment', async () => {
      await requested();
      await pr.propose('And this?');
      await pr.assess({ ...wait, concerns: [silent] });
      expect(pr.submitted()).toHaveLength(2);
      expect(alerts()).toEqual([]);
    });

    it('is a wait only with something for the author', async () => {
      await requested();
      await expect(pr.assess({ ...wait, concerns: [silent] })).rejects.toThrow(
        'tells them nothing',
      );
      await expect(pr.assess({ ...wait, concerns: [decide('T_1')] })).rejects.toThrow(
        'tells them nothing',
      );
      await pr.assess({ outcome: 'approve', reason: 'All is done.', concerns: [decide('T_1')] });
      expect(pr.submitted().at(-1)).toMatchObject({ event: 'approve' });
    });

    it('is the request when the host refuses the reminder', async () => {
      await argue(0);
      await pr.request();
      pr.world.env.host.submitFail = new Error('The host says no.');
      await pr.assess({ ...wait, concerns: [silent] });
      for (let index = 0; index < 3; index += 1) await pr.settle();
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).toMatchObject({ advice: 'review_again' });
    });
  });

  describe('after three replies in one discussion', () => {
    it('is the discussion, one time, and the author gets no more replies', async () => {
      await argue(3);
      expect(replies()).toHaveLength(3);
      expect(alerts()).toEqual([]);
      await pr.say('T_1', 'mona', 'No, 4.');
      const answer = await pr.assess({ ...wait, concerns: [reply('T_1', 'Yes, 4.')] });
      expect(replies()).toHaveLength(3);
      expect(answer).toContain('three replies');
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]!.review!.concerns).toEqual(['T_1']);
      expect(await pr.concern('T_1')).toMatchObject({
        group: 'needs_you',
        suggestedReply: 'Yes, 4.',
      });
      await pr.read();
      expect(alerts()).toHaveLength(1);
    });

    it('starts to count again after the owner answers there', async () => {
      await argue(3);
      await pr.say('T_1', 'owner', 'Please change it.');
      await pr.assess({
        ...wait,
        concerns: [decide('T_1', { decision: 'waiting', note: 'The owner wants it.' })],
      });
      await pr.say('T_1', 'mona', 'How?');
      await pr.assess({ ...wait, concerns: [reply('T_1', 'With a lock.')] });
      expect(replies()).toHaveLength(4);
      expect(alerts()).toEqual([]);
    });

    it('starts to count again after the owner answers in the chat', async () => {
      await argue(3);
      await pr.say('T_1', 'mona', 'No, 4.');
      await pr.assess({ ...wait, concerns: [reply('T_1', 'Yes, 4.')] });
      await pr.assess({
        ...wait,
        concerns: [reply('T_1', 'The project needs it.')],
        owner_answered: ['T_1'],
      });
      expect(replies().at(-1)).toBe(`${LABEL}The project needs it.`);
      expect((await pr.concern('T_1')).group).toBe('waiting');
    });

    it('does not hold back the other discussions', async () => {
      await argue(3);
      await pr.push('one\nTHREE\nthree\n');
      await pr.propose('And here?');
      await pr.assess({
        ...wait,
        concerns: [decide('T_1', { decision: 'waiting', note: 'It is still wrong.' })],
      });
      expect(pr.submitted().at(-1)!.threads).toHaveLength(1);
      await pr.say('T_1', 'mona', 'No, 4.');
      await pr.assess({
        ...wait,
        concerns: [reply('T_1', 'Yes, 4.'), decide('T_2', { decision: 'waiting' })],
      });
      await pr.say('T_2', 'mona', 'Because.');
      await pr.assess({
        ...wait,
        concerns: [reply('T_1', 'Yes, 4.'), reply('T_2', 'That is no reason.')],
      });
      expect(replies().at(-1)).toBe(`${LABEL}That is no reason.`);
      expect(replies()).toHaveLength(4);
    });
  });

  describe('of a comment outside the discussions', () => {
    const answer = (id: string, body: string) => ({ replies: [{ comment_id: id, body }] });

    it('is nothing while the agent answers it', async () => {
      await argue(0);
      await pr.comment('W_1', 'mona', 'Do you want this in two pull requests?');
      await pr.assess({
        ...wait,
        concerns: [decide('T_1', { decision: 'waiting' })],
        ...answer('W_1', 'One is fine.'),
      });
      expect(pr.submitted().at(-1)).toMatchObject({
        event: 'comment',
        body: `${LABEL}> @mona: Do you want this in two pull requests?\n\nOne is fine.`,
        replies: [],
      });
      expect(alerts()).toEqual([]);
    });

    it('is the question after three answers', async () => {
      await argue(0);
      for (let index = 1; index <= 4; index += 1) {
        await pr.comment(`W_${index}`, 'mona', `Why, ${index}?`);
        await pr.assess({
          ...wait,
          concerns: [decide('T_1', { decision: 'waiting' })],
          ...answer(`W_${index}`, `Because, ${index}.`),
        });
      }
      expect(pr.submitted()).toHaveLength(4);
      expect(alerts()).toHaveLength(1);
      expect(alerts()[0]).toMatchObject({ advice: 'ask_owner' });
    });

    it('takes only a comment of the author that the message had', async () => {
      await argue(0);
      await pr.comment('W_1', 'someone', 'Nice.');
      await pr.push('one\nTHREE\nthree\n');
      await expect(
        pr.assess({
          ...wait,
          concerns: [decide('T_1', { decision: 'waiting' })],
          ...answer('W_1', 'Yes.'),
        }),
      ).rejects.toThrow('W_1');
    });
  });

  it('is nothing about an early request, which gets a reminder with the label', async () => {
    await argue(0);
    await pr.request();
    await pr.assess({
      ...wait,
      concerns: [decide('T_1', { decision: 'waiting', note: 'Nobody changed it.' })],
    });
    expect(pr.submitted()).toHaveLength(2);
    expect(pr.submitted()[1]!.body).toContain('Why?');
    expect(pr.submitted()[1]!.body.startsWith(LABEL)).toBe(true);
    await pr.read();
    expect(pr.submitted()).toHaveLength(2);
    expect(alerts()).toEqual([]);
  });

  it('is a review that the host refuses three times, one time', async () => {
    pr.world.env.host.submitFail = new Error('The host says no.');
    await argue(0);
    await pr.settle();
    await pr.settle();
    await pr.settle();
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]!.body).toContain('The host says no.');
  });

  it('is their own review on the host while it holds back the one of the agent', async () => {
    await pr.change({ ownPending: { totalCount: 1 } });
    await argue(0);
    expect(pr.submitted()).toEqual([]);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toMatchObject({ advice: 'finish_review' });
  });
});
