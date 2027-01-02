import { describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { autoreview, LABEL } from '../../test/autoreview.ts';

describe('the replies of autoreview', manyGitCommands, () => {
  const pr = autoreview();
  const { decide, sends } = pr.world;
  const wait = { outcome: 'wait' as const, reason: 'The author must answer.' };
  const approve = { outcome: 'approve' as const, reason: 'Nothing is wrong.' };
  const reply = (id: string, text: string) =>
    decide(id, { decision: 'waiting', note: 'A part is missing.', suggested_reply: text });
  const last = () => pr.submitted().at(-1)!;
  /** The agent comments on a line, and the comment is in the thread T_1. */
  const commented = async () => {
    await pr.propose('Why?');
    await pr.assess(wait);
  };

  describe('in a thread', () => {
    it('go out with the round after the author answered', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
      await pr.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
      expect(pr.submitted()).toHaveLength(2);
      expect(last()).toMatchObject({
        event: 'comment',
        body: `${LABEL}I replied in 1 discussion.`,
        threads: [],
        replies: [{ threadId: 'T_1', body: `${LABEL}That is no reason.` }],
      });
    });

    it('go out in one review with the new comments', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
      await pr.propose('And here?');
      await pr.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
      expect(pr.submitted()).toHaveLength(2);
      expect(last().body).toBe(
        `${LABEL}I left 1 comment on the changes, and replied in 1 discussion.`,
      );
      expect(last().threads).toHaveLength(1);
      expect(last().replies).toHaveLength(1);
    });

    it('are no news for the agent, and no answer of the owner', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
      await pr.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
      const before = sends().length;
      await pr.read();
      await pr.settle();
      expect(sends()).toHaveLength(before);
      expect(pr.submitted()).toHaveLength(2);
      expect(await pr.concern('T_1')).toMatchObject({
        group: 'waiting',
        note: 'A part is missing.',
      });
      expect((await pr.concern('T_1')).suggestedReply).toBeUndefined();
      await pr.say('T_1', 'mona', 'You are right.');
      expect(sends()).toHaveLength(before + 1);
    });

    it('do not go out when the author only pushed', async () => {
      await commented();
      await pr.push('one\nTHREE\nthree\n');
      const answer = await pr.assess({ ...wait, concerns: [reply('T_1', 'Half of it.')] });
      expect(pr.submitted()).toHaveLength(1);
      expect(answer).toContain('T_1');
      expect(answer).toContain('did nothing there');
    });

    it('go out after a push when the author requests a review', async () => {
      await commented();
      await pr.push('one\nTHREE\nthree\n');
      await pr.request();
      await pr.assess({ ...wait, concerns: [reply('T_1', 'Half of it.')] });
      expect(last().replies).toEqual([{ threadId: 'T_1', body: `${LABEL}Half of it.` }]);
    });

    it('do not go out after a newer answer of the author', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
      await pr.world.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
      await pr.say('T_1', 'mona', 'I fix it.');
      await pr.settle();
      expect(pr.submitted()).toHaveLength(1);
    });

    it('do not go out after the owner took over', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
      await pr.world.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
      await pr.world.env.client.request('reviews.setPermission', {
        sessionId: pr.world.session.id,
        permission: 'ask',
      });
      await pr.settle();
      expect(pr.submitted()).toHaveLength(1);
      expect((await pr.concern('T_1')).suggestedReply).toBe('That is no reason.');
    });

    it('stay with the owner when only the owner can decide', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'When do we ship?');
      await pr.assess({
        outcome: 'ask_owner',
        reason: 'Only the owner knows the date.',
        concerns: [decide('T_1', { decision: 'ask_owner', suggested_reply: 'In May.' })],
      });
      expect(pr.submitted()).toHaveLength(1);
      expect(await pr.concern('T_1')).toMatchObject({
        group: 'needs_you',
        suggestedReply: 'In May.',
      });
    });
  });

  describe('that sessionhub sends when something changes', () => {
    const answer = () => pr.assess({ ...wait, concerns: [reply('T_1', 'That is no reason.')] });
    const host = () => pr.world.env.host;
    /** `change` happens after the last request before the one that publishes the next review. */
    const changeDuring = (change: () => void) => {
      const send = host().submitReview.bind(host());
      vi.spyOn(host(), 'submitReview').mockImplementationOnce((input) =>
        send({
          ...input,
          beforePublish: async () => {
            change();
            await input.beforePublish?.();
          },
        }),
      );
    };
    const answered = async () => {
      await commented();
      await pr.say('T_1', 'mona', 'Because.');
    };

    it('do not go out after an answer that the daemon did not read', async () => {
      await answered();
      const send = host().submitReview.bind(host());
      vi.spyOn(host(), 'submitReview').mockImplementationOnce((input) => {
        pr.write('T_1', 'mona', 'I found a reason.');
        return send(input);
      });
      await answer();
      expect(pr.submitted()).toHaveLength(1);
      expect(sends().at(-1)).toContain('I found a reason.');
    });

    it('do not go out after an answer before the last request', async () => {
      await answered();
      changeDuring(() => pr.write('T_1', 'mona', 'I found a reason.'));
      await answer();
      expect(pr.submitted()).toHaveLength(1);
      expect(pr.world.record().following.rounds).toHaveLength(1);
      expect(sends().at(-1)).toContain('I found a reason.');
    });

    it('do not go out after a push before the last request', async () => {
      await answered();
      changeDuring(() =>
        pr.alter({ headRefOid: pr.world.push({ 'changed.txt': 'one\nTHREE\nthree\n' }) }),
      );
      await answer();
      expect(pr.submitted()).toHaveLength(1);
    });

    it('holds back a reply and new inline comment when the final read shows a retarget', async () => {
      await answered();
      await pr.propose('And here?');
      const send = host().submitReview.bind(host());
      vi.spyOn(host(), 'submitReview').mockImplementationOnce((input) =>
        send({
          ...input,
          beforePublish: async () => {
            await input.beforePublish?.();
            host().reviewable.get('acme/widgets#1')!.baseRefName = 'release';
          },
        }),
      );
      await answer();
      expect(pr.submitted()).toHaveLength(1);
      expect(pr.world.record().following.rounds).toHaveLength(1);
    });

    it.each(['before', 'during'])(
      'do not go out when the owner takes over %s the final pending review read',
      async (when) => {
        await answered();
        const { client, daemon } = pr.world.env;
        const sessionId = pr.world.session.id;
        let takeover: Promise<unknown> | undefined;
        const takeOver = async () => {
          takeover = client.request('reviews.setPermission', { sessionId, permission: 'ask' });
          await vi.waitFor(() => expect(daemon.reviewSessions.isHeldBack(sessionId)).toBe(true));
        };
        const send = host().submitReview.bind(host());
        vi.spyOn(host(), 'submitReview').mockImplementationOnce((input) =>
          send({
            ...input,
            beforePublish: async () => {
              if (when === 'before') await takeOver();
              await input.beforePublish?.();
            },
            checkPendingTarget: async (target) => {
              if (when === 'during') await takeOver();
              await input.checkPendingTarget?.(target);
            },
          }),
        );
        await answer();
        await takeover;
        await pr.settle();
        expect(pr.submitted()).toHaveLength(1);
        expect(pr.world.record().following.rounds).toHaveLength(1);
        expect((await pr.concern('T_1')).suggestedReply).toBe('That is no reason.');
      },
    );
  });

  describe('of a settled thread', () => {
    it('go out before the thread is resolved and the approval', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'The other part needs it.');
      await pr.assess({
        ...approve,
        concerns: [decide('T_1', { suggested_reply: 'Then it can stay.' })],
      });
      expect(pr.submitted().map(({ event }) => event)).toEqual(['comment', 'comment', 'approve']);
      expect(pr.submitted()[1]!.replies).toEqual([
        { threadId: 'T_1', body: `${LABEL}Then it can stay.` },
      ]);
      expect(pr.resolves()).toEqual(['resolve T_1']);
    });

    it('hold the thread open while the host refuses them', async () => {
      await commented();
      await pr.say('T_1', 'mona', 'The other part needs it.');
      pr.world.env.host.submitFail = new Error('The host says no.');
      await pr.assess({
        ...approve,
        concerns: [decide('T_1', { suggested_reply: 'Then it can stay.' })],
      });
      expect(pr.resolves()).toEqual([]);
      pr.world.env.host.submitFail = null;
      await pr.settle();
      expect(last().event).toBe('approve');
      expect(pr.resolves()).toEqual(['resolve T_1']);
    });

    it.each([
      [
        'the host refused them three times',
        () => {
          pr.world.env.host.submitFail = new Error('The host says no.');
        },
      ],
      ['a review of the owner holds them back', () => pr.alter({ ownPending: { totalCount: 1 } })],
    ])('hold the thread open and the approval back while %s', async (_, fail) => {
      await commented();
      await pr.say('T_1', 'mona', 'The other part needs it.');
      fail();
      await pr.assess({
        ...approve,
        concerns: [decide('T_1', { suggested_reply: 'Then it can stay.' })],
      });
      for (let index = 0; index < 3; index += 1) await pr.settle();
      pr.world.env.host.submitFail = null;
      await pr.settle();
      expect(pr.submitted()).toHaveLength(1);
      expect(pr.resolves()).toEqual([]);
    });
  });

  describe('of a thread that the author resolved without a fix', () => {
    it('reopen it', async () => {
      await commented();
      await pr.resolve('T_1', 'mona');
      const before = sends().length;
      await pr.assess({ ...wait, concerns: [reply('T_1', 'It still fails for 0.')] });
      expect(last().replies).toEqual([{ threadId: 'T_1', body: `${LABEL}It still fails for 0.` }]);
      expect(pr.resolves()).toEqual(['unresolve T_1']);
      expect((await pr.concern('T_1')).group).toBe('waiting');
      await pr.read();
      expect(sends()).toHaveLength(before);
      expect(pr.world.alerts).toEqual([]);
    });

    it('leave it to the owner who took over before they went out', async () => {
      await commented();
      await pr.resolve('T_1', 'mona');
      await pr.world.assess({ ...wait, concerns: [reply('T_1', 'It still fails for 0.')] });
      await pr.world.env.client.request('reviews.setPermission', {
        sessionId: pr.world.session.id,
        permission: 'ask',
      });
      await pr.settle();
      expect(pr.resolves()).toEqual([]);
      expect(await pr.concern('T_1')).toMatchObject({
        group: 'needs_you',
        suggestedReply: 'It still fails for 0.',
      });
    });

    it('must say what is missing', async () => {
      await commented();
      await pr.resolve('T_1', 'mona');
      await expect(
        pr.assess({ ...wait, concerns: [decide('T_1', { decision: 'waiting' })] }),
      ).rejects.toThrow('suggested_reply');
    });
  });

  describe('about points without a line', () => {
    it('are possible for each point that the agent gave', async () => {
      await pr.propose(null, ['Please add a test.', 'Name the flag in the docs.']);
      await pr.assess(wait);
      expect(last().body).toBe(`${LABEL}- Please add a test.\n- Name the flag in the docs.`);
      expect(pr.points().map(({ text }) => text)).toEqual([
        'Please add a test.',
        'Name the flag in the docs.',
      ]);
      const [test, docs] = pr.points();
      await pr.comment('W_1', 'mona', 'The test is there. No docs.');
      expect(sends().at(-1)).not.toContain('Read these comments of the owner');
      await pr.assess({
        ...wait,
        concerns: [
          decide(test!.id, { answers: ['W_1'] }),
          { ...reply(docs!.id, 'Users look for it there.'), answers: ['W_1'] },
        ],
      });
      expect(last()).toMatchObject({
        event: 'comment',
        body: `${LABEL}> Name the flag in the docs.\n\nUsers look for it there.`,
        threads: [],
        replies: [],
      });
      expect((await pr.concern(test!.id)).group).toBe('settled');
      expect(await pr.concern(docs!.id)).toMatchObject({
        group: 'waiting',
        note: 'A part is missing.',
      });
      const before = sends().length;
      await pr.read();
      expect(sends()).toHaveLength(before);
    });

    it('wait for another answer of the author after a reply', async () => {
      await pr.propose(null, ['Please add a test.']);
      await pr.assess(wait);
      expect(last().body).toBe(`${LABEL}Please add a test.`);
      const [test] = pr.points();
      await pr.comment('W_1', 'mona', 'No.');
      await pr.assess({
        ...wait,
        concerns: [{ ...reply(test!.id, 'It broke before.'), answers: ['W_1'] }],
      });
      await pr.push('one\nTHREE\nthree\n');
      expect(sends().at(-1)).toContain('It broke before.');
      await pr.assess({ ...wait, concerns: [reply(test!.id, 'Still no test.')] });
      expect(pr.submitted()).toHaveLength(2);
    });

    it('are refused outside a review that the agent runs', async () => {
      await pr.world.env.client.request('reviews.setPermission', {
        sessionId: pr.world.session.id,
        permission: 'ask',
      });
      await expect(pr.propose(null, ['Please add a test.'])).rejects.toThrow('points');
    });
  });
});
