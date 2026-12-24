import { describe, expect, it, vi } from 'vitest';
import { sessionRecord, memoryStore } from '../../test/helpers.ts';
import { ProjectService } from './project-service.ts';
import type { SessionService } from '../sessions/session-service.ts';
import { reviewRequest } from '../agents/design-tools.ts';
import { asksAgent } from './discussion-agent.ts';

describe('decision questions', () => {
  it('distinguishes contractions from quoted mentions', () => {
    expect(asksAgent("It's ready. @agent what's left?")).toBe(true);
    expect(asksAgent("She wrote 'what's @agent doing?'")).toBe(false);
    expect(asksAgent('She wrote ‘what’s @agent doing?’')).toBe(false);
  });

  it('ignores quoted, code and indirect mentions', () => {
    for (const line of [
      '> @agent help',
      '> The reviewer wrote\n@agent check this',
      '> The reviewer wrote\n> please check\n@agent help',
      'She wrote «please @agent explain this»',
      'She wrote &ldquo;please @agent check this&rdquo;',
      'She wrote &#34;please @agent check this&#34;',
      'Use \\@agent to ask a question',
      'Example `@agent` or &#64;agent',
      'They said „please @agent explain this“',
      'mail@agent.test',
      'The address is **mail**@agent.test',
      'The address is `mail`@agent.test',
      'The address is [mail](https://example.com)@agent.test',
      '**@agent**name',
      '`@agent`',
      'Example: <code>@agent check this</code>',
      'See <a href="example">@agent check this</a>',
      'He wrote <q>@agent check this</q>',
      '~~~yaml\n@agent\n~~~',
      '@agent2',
      '    @agent',
      '"@agent"',
      'She wrote “please check\n@agent before publishing.”',
      'She wrote "please check\n@agent before publishing."',
      'She wrote `please check\n@agent before publishing.`',
      'Here is ``code ` and @agent help``',
      '\t@agent check',
    ])
      expect(asksAgent(line)).toBe(false);
    expect(asksAgent('What happens here, @agent?')).toBe(true);
    expect(asksAgent('Previous paragraph\n\n**@agent** check this')).toBe(true);
    expect(asksAgent('Example: <code>@agent ignore</code> @agent explain')).toBe(true);
    expect(asksAgent('<pre>@agent ignore</pre>\n\n@agent explain')).toBe(true);
    expect(asksAgent('> The reviewer wrote\n\n@agent check this')).toBe(true);
    expect(asksAgent('She wrote “first\n@agent check.”\n@agent, please verify.')).toBe(true);
  });

  it.each([
    ['accept', 'offline'],
    ['reject', 'offline'],
    ['accept', 'agent missing'],
  ] as const)(
    'starts one turn for a direct mention on %s and none on replay (%s)',
    async (kind, failure) => {
      const store = memoryStore();
      const create = vi.fn(async () => {
        if (failure === 'offline') throw new Error('Offline');
        const agent = sessionRecord({ id: 'private', state: 'starting' });
        store.insertSession(agent);
        return agent;
      });
      const agentRunning = vi.fn(() => false);
      const refreshAgents = vi.fn(async () => {
        if (agentRunning.mock.calls.length) store.updateSession('private', { state: 'ended' });
      });
      const service = new ProjectService({
        store,
        sessions: { create, refreshAgents, agentRunning } as unknown as SessionService,
        identity: { memberId: 'member', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
        notify: () => {},
      });
      const id = service.create({ name: 'Cache' }).id;
      service.review(id, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Caches',
        sections: [{ id: 'a', title: 'API', notes: '', body: 'Rolling', global: true }],
        links: [],
        steps: [],
        phases: [],
      });
      const decision = service.review(id, {
        kind: 'propose',
        proposal: {
          title: 'Scope',
          reason: 'Upgrade',
          alternatives: '',
          consequences: '',
          plan: [{ kind: 'summary', text: 'Cache upgrades' }],
          sections: [],
          links: [],
        },
      })!;
      const outcome = {
        kind,
        decisionId: decision.id,
        revision: 1,
        text: '@agent check migration',
      };
      service.review(id, outcome);
      await service.discussions.stop();
      if (failure === 'agent missing') expect(agentRunning).toHaveBeenCalledWith('private');
      expect(create).toHaveBeenCalledOnce();
      service.rebuild(id);
      expect(() => service.review(id, outcome)).toThrow();
      await service.discussions.stop();
      expect(create).toHaveBeenCalledOnce();
      expect(service.get(id).design?.decisions[0]?.comments).toMatchObject([
        {
          text: outcome.text,
          agentStatus: 'failed',
          askAgent: true,
          outcome: kind === 'accept' ? 'accepted' : 'rejected',
        },
      ]);
      store.db.close();
    },
  );

  it('starts on demand without assigning project work and posts exactly one answer', async () => {
    const store = memoryStore();
    const create = vi.fn(
      async (
        _params: unknown,
        _source: string,
        options: { beforeLaunch: (record: { id: string }) => Promise<void> },
      ) => {
        const id = store.getSession('private') ? 'replacement' : 'private';
        const agent = sessionRecord({ id, hooksSeen: true });
        agent.cwd = process.cwd();
        store.insertSession(agent);
        await options.beforeLaunch(agent);
        return agent;
      },
    );
    const agentRunning = vi.fn(() => true);
    const reopen = vi.fn(async () => {
      store.updateSession('private', { state: 'starting', hooksSeen: false });
      agentRunning
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(true)
        .mockImplementation(() => {
          store.updateSession('private', { state: 'idle', hooksSeen: true });
          return true;
        });
    });
    const deliverToAgent = vi.fn<SessionService['deliverToAgent']>(async () => true);
    const tracksTurns = vi.fn(() => true);
    const sessions = {
      create,
      isCodexSession: () => false,
      tracksTurns,
      agentRunning,
      agentProcessRunning: agentRunning,
      reopen,
      deliverToAgent,
      refreshAgents: async () => {},
      takesMessage: () => true,
      queueOpen: () => false,
    } as unknown as SessionService;
    const service = new ProjectService({
      store,
      sessions,
      identity: { memberId: 'member', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
      notify: () => {},
    });
    const id = service.create({ name: 'Cache' }).id;
    service.review(id, {
      kind: 'publish',
      requestId: 'first',
      summary: 'Caches',
      sections: [{ id: 'a', title: 'API', notes: '', body: 'Rolling', global: true }],
      links: [],
      steps: [],
      phases: [],
    });
    const section = service.get(id).design!.sections[0]!;
    const decision = service.review(id, {
      kind: 'propose',
      proposal: {
        title: 'Opt in',
        reason: 'Upgrades',
        alternatives: 'auto',
        consequences: 'controlled',
        sections: [
          {
            sectionId: section.id,
            baseRevision: 1,
            title: section.title,
            body: 'Manual',
            global: true,
            notes: '',
          },
        ],
        links: [],
        plan: [],
      },
    })!;
    const comment = { kind: 'comment', decisionId: decision.id, revision: 1 } as const;
    for (const text of ['A simple comment', 'She wrote "ask @agent why"', '    @agent check']) {
      service.review(id, reviewRequest.parse({ ...comment, text }));
    }
    await service.discussions.stop();
    expect(create).not.toHaveBeenCalled();
    store.insertSession(
      sessionRecord({ id: 'removed', cwd: process.cwd() + '/missing-checkout', state: 'ended' }),
    );
    store.insertSession(sessionRecord({ id: 'available', cwd: process.cwd() }));
    for (const sessionId of ['removed', 'available'])
      service.request(id, { kind: 'joinSession', sessionId }, { sessionId: null, confirmed: [] });
    const request = service
      .review(id, { ...comment, text: '@agent check upgrades' })!
      .comments.at(-1)!;
    await service.discussions.stop();
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({ cwd: process.cwd() });
    expect(service.get(id).sessionIds).not.toContain('private');
    expect(() =>
      service.request(
        id,
        { kind: 'joinSession', sessionId: 'private' },
        { sessionId: null, confirmed: [] },
      ),
    ).toThrow(/discussion/i);
    expect(service.discussions.of('private')?.decisionId).toBe(decision.id);
    const answer = { ...comment, text: '@agent consider stored policies', replyTo: request.id };
    const queued = service.review(id, { ...comment, text: '@agent why?' })!.comments.at(-1)!;
    await service.discussions.stop();
    expect(deliverToAgent).not.toHaveBeenCalled();
    expect(() => service.review(id, { ...answer, replyTo: queued.id }, 'private')).toThrow(
      /active question/,
    );
    service.review(id, answer, 'private');
    const event = JSON.stringify(store.projectEvents(id).at(-1)?.body);
    expect(event).toContain(answer.text);
    expect(event).not.toContain('Opt in');
    expect(event).not.toContain(queued.text);
    expect(() => service.review(id, answer, 'private')).toThrow();
    expect(() => service.review(id, { ...comment, kind: 'accept' }, 'private')).toThrow();
    service.discussionEnded('private');
    await service.discussions.stop();
    expect(
      service.get(id).design!.decisions[0]!.comments.find((c) => c.text === '@agent why?')
        ?.agentStatus,
    ).toBe('pending');
    expect(create).toHaveBeenCalledOnce();
    expect(deliverToAgent).toHaveBeenCalledOnce();
    const delivery = deliverToAgent.mock.calls[0]![2];
    expect(delivery.canSubmit?.()).toBe(true);
    service.rebuild(id);
    expect(service.get(id).design!.decisions[0]!.comments).toHaveLength(6);
    service.discussionEnded('private', true);
    expect(delivery.canSubmit?.()).toBe(false);
    service.start();
    expect(
      service.get(id).design!.decisions[0]!.comments.find((c) => c.text === '@agent why?')
        ?.agentStatus,
    ).toBe('failed');
    expect(deliverToAgent).toHaveBeenCalledOnce();
    const question = service
      .get(id)
      .design!.decisions[0]!.comments.find((c) => c.agentStatus === 'failed')!;
    store.updateSession('private', { state: 'ended' });
    service.review(id, { kind: 'retry', decisionId: decision.id, commentId: question.id });
    expect(delivery.canSubmit?.()).toBe(false);
    await service.discussions.stop();
    expect(reopen).toHaveBeenCalledOnce();
    expect(store.getSession('private')?.state).toBe('idle');
    expect(deliverToAgent).toHaveBeenCalledTimes(2);
    tracksTurns.mockReturnValue(false);
    service.review(
      id,
      { ...comment, text: 'Check existing caches', replyTo: question.id },
      'private',
    );
    service.review(id, { ...comment, text: '@agent what about new caches?' });
    await service.discussions.stop();
    expect(deliverToAgent).toHaveBeenCalledTimes(3);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      service.discussionEnded('private');
      const silent = service
        .review(id, { ...comment, text: '@agent check again?' })!
        .comments.at(-1)!;
      await vi.waitFor(() => expect(deliverToAgent).toHaveBeenCalledTimes(4));
      await vi.advanceTimersByTimeAsync(10 * 60_000 + 5_000);
      expect(
        service.get(id).design!.decisions[0]!.comments.find((c) => c.id === silent.id)?.agentStatus,
      ).toBe('failed');
      const last = service.review(id, { ...comment, text: '@agent any risks?' })!.comments.at(-1)!;
      await vi.waitFor(() => expect(deliverToAgent).toHaveBeenCalledTimes(5));
      agentRunning.mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(30_000);
      const status = () =>
        service.get(id).design!.decisions[0]!.comments.find((c) => c.id === last.id)?.agentStatus;
      expect(status()).toBe('failed');
      expect(store.getSession('private')?.state).toBe('idle');
      service.review(id, { kind: 'retry', decisionId: decision.id, commentId: last.id });
      await service.discussions.stop();
      expect(reopen).toHaveBeenCalledTimes(2);
      expect(status()).toBe('pending');
      tracksTurns.mockReturnValue(true);
      agentRunning.mockReturnValue(true);
      store.updateSession('private', { hooksSeen: false, state: 'idle' });
      service.review(id, { ...comment, text: 'No risks', replyTo: last.id }, 'private');
      expect(service.discussions.activeQuestion(id, decision.id)).toBeUndefined();
      const followUp = service
        .review(id, { ...comment, text: '@agent any alternatives?' })!
        .comments.at(-1)!;
      await service.discussions.stop();
      expect(deliverToAgent).toHaveBeenCalledTimes(7);
      expect(service.discussions.activeQuestion(id, decision.id)).toBe(followUp.id);
      service.review(id, { ...comment, text: 'Manual upgrades', replyTo: followUp.id }, 'private');
      store.updateSession('private', { state: 'archived' });
      const question = service
        .review(id, { ...comment, text: '@agent what about existing caches?' })!
        .comments.at(-1)!;
      await service.discussions.stop();
      expect(create).toHaveBeenCalledTimes(2);
      expect(service.discussions.of('private')).toBeUndefined();
      const answered = service.review(
        id,
        { ...comment, text: 'Keep rolling', replyTo: question.id },
        'replacement',
      )!;
      expect(answered.comments.slice(-3)).toMatchObject([
        { sessionId: 'private', text: 'Manual upgrades' },
        { id: question.id, agentStatus: 'answered' },
        { sessionId: 'replacement', replyTo: question.id },
      ]);
    } finally {
      await service.stop();
      vi.useRealTimers();
      store.db.close();
    }
  });
});
