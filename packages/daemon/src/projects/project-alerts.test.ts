import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectAutopilot,
  PlanChange,
  ProjectAlert,
  ReviewProposal,
} from '@sessionhub/protocol';
import { memoryStore, sessionRecord } from '../../test/helpers.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import { ProjectService } from './project-service.ts';

const app = { sessionId: null, confirmed: [] };

describe('project alerts', () => {
  let store: Store;
  let service: ProjectService;
  let alerts: ProjectAlert[];
  let projectId: string;
  let sectionId: string;
  let stepId: string;

  beforeEach(() => {
    store = memoryStore();
    alerts = [];
    let reviewers = 0;
    const sessions = {
      // Plays the agent of a discussion: its session starts and stays at work.
      create: async (
        _params: unknown,
        _source: string,
        options: { beforeLaunch: (record: { id: string }) => Promise<void> },
      ) => {
        const agent = sessionRecord({ id: reviewers++ ? 'another' : 'private', hooksSeen: true });
        store.insertSession(agent);
        await options.beforeLaunch(agent);
        return agent;
      },
      archive: async () => {},
      refreshAgents: async () => {},
      agentRunning: () => true,
      tracksTurns: () => true,
      sendToAgent: () => true,
    } as unknown as SessionService;
    service = new ProjectService({
      store,
      sessions,
      identity: { memberId: 'm1', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' },
      notify: () => {},
      alert: (alert) => alerts.push(alert),
    });
    projectId = service.create({ name: 'Cache' }).id;
    for (const id of ['a', 'b']) {
      store.insertSession(sessionRecord({ id, title: `Session ${id}` }));
      service.request(projectId, { kind: 'joinSession', sessionId: id }, app);
    }
    service.review(projectId, {
      kind: 'publish',
      requestId: 'first',
      summary: 'Caches',
      sections: [{ id: 'api', title: 'API', notes: '', body: 'Rolling', global: true }],
      links: [],
      steps: [{ id: 'held', title: 'Parser', sessionId: 'b' }],
      phases: [],
    });
    const { design, steps } = service.get(projectId);
    sectionId = design!.sections[0]!.id;
    stepId = steps[0]!.id;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await service.stop();
    store.db.close();
  });

  const waiting = () => service.waiting([projectId])[0]!.waiting;

  const proposal = (title: string, body = 'Manual'): ReviewProposal => ({
    title,
    reason: 'Upgrades',
    alternatives: '',
    consequences: '',
    sections: [{ sectionId, baseRevision: 1, title: 'API', notes: '', body, global: true }],
    plan: [],
    links: [],
  });

  const propose = (title = 'Manual upgrades') => {
    const decision = service.review(
      projectId,
      { kind: 'propose', proposal: proposal(title) },
      'a',
    )!;
    service.startDecisionReviews(service.get(projectId), 1, () => true);
    return decision;
  };

  const mode = (decisionMode: ProjectAutopilot['decisionMode'], enabled = true) =>
    service.setAutopilot({ projectId, enabled, limit: 1, prompt: null, decisionMode });

  describe('autopilot decisions', () => {
    it('saves the mode, accepts new proposals immediately and keeps their author on replay', () => {
      const earlier = propose();
      mode('autonomous');
      alerts.length = 0;
      const decision = propose('Change default');
      expect(decision).toMatchObject({
        status: 'accepted',
        outcome: { mode: 'autonomous', sessionId: 'a' },
      });
      expect(alerts).toEqual([]);
      service.rebuild(projectId);
      const view = service.get(projectId);
      expect(view.autopilot?.decisionMode).toBe('autonomous');
      expect(view.design?.sections[0]?.body).toBe('Manual');
      expect(view.design?.decisions[1]).toEqual(decision);
      expect(waiting()).toEqual([{ kind: 'decision', decisionId: earlier.id, revision: 1 }]);
    });

    it('keeps proposals manual when paused and rejects unknown modes', () => {
      expect(() => mode('other' as never)).toThrow();
      mode('autonomous', false);
      expect(propose().status).toBe('pending');
      expect(alerts).toHaveLength(1);
    });

    it('accepts dependent steps introduced in a single proposal', () => {
      mode('autonomous');
      const decision = service.review(
        projectId,
        {
          kind: 'propose',
          proposal: {
            ...proposal('Add steps'),
            plan: [
              { kind: 'add', id: 'writer', title: 'Write', sessionId: null, after: null },
              { kind: 'add', id: 'proof', title: 'Proofread', sessionId: null, after: 'writer' },
            ],
          },
        },
        'a',
      )!;
      expect(decision.status).toBe('accepted');
      expect(service.get(projectId).steps.map((s) => s.title)).toEqual([
        'Write',
        'Proofread',
        'Parser',
      ]);
    });
    it('leaves a reserved step for the session that is starting', () => {
      planChange([{ kind: 'add', title: 'Client', after: null, sessionId: null }]);
      const free = service.get(projectId).steps[0]!.id;
      mode('autonomous');
      const reservation = service.reserveSteps(projectId, [free], false);
      try {
        const decision = service.review(
          projectId,
          {
            kind: 'propose',
            proposal: {
              ...proposal('Take client'),
              plan: [{ kind: 'assign', stepId: free, sessionId: 'a' }],
            },
          },
          'a',
        )!;
        expect(decision.status).toBe('pending');
        expect(service.get(projectId).steps[0]?.sessionId).toBeNull();
      } finally {
        reservation.cancel();
      }
    });

    it('leaves edits to another session’s step for the owner', () => {
      mode('autonomous');
      const decision = service.review(
        projectId,
        {
          kind: 'propose',
          proposal: {
            ...proposal('Update parser'),
            plan: [{ kind: 'rename', stepId, title: 'Read cache' }],
          },
        },
        'a',
      )!;
      expect(decision.status).toBe('pending');
      expect(service.get(projectId).steps[0]?.title).toBe('Parser');
      expect(alerts).toHaveLength(1);
    });

    it.each(['direct', 'phase'])(
      'leaves %s links on another session’s step for the owner',
      (scope) => {
        mode('autonomous');
        const links = { sectionIds: [sectionId], decisionIds: [], files: [] };
        const reason = 'Parser must follow the API.';
        const change = proposal('Link parser to API');
        change.sections = [];
        if (scope === 'direct') change.links = [{ stepId, links, reason }];
        else change.phases = [{ id: 'parse', title: 'Parsing', stepIds: [stepId], links, reason }];
        const decision = service.review(projectId, { kind: 'propose', proposal: change }, 'a')!;
        expect(decision.status).toBe('pending');
        expect(waiting()).toEqual([{ kind: 'decision', decisionId: decision.id, revision: 1 }]);
      },
    );

    const verdict = (decisionId: string, revision = 1) => ({
      kind: 'reject' as const,
      decisionId,
      revision,
      text: 'Keep rolling upgrades.',
    });

    it('refuses a reviewer that reports the proposing conversation', () => {
      mode('delegated');
      store.updateSession('a', { agentSessionId: 'original' });
      const { id } = propose();
      store.updateSession('private', { agent: 'another-profile', agentSessionId: 'original' });
      expect(() => service.review(projectId, verdict(id), 'private')).toThrow(/conversation/i);
      service.discussionEnded('private');
      expect(waiting()).toEqual([{ kind: 'decision', decisionId: id, revision: 1 }]);
    });

    it('accepts a verdict only from the reviewer of that revision, with no owner alert', () => {
      mode('delegated');
      const { id } = propose();
      expect(waiting()).toEqual([]);
      expect(alerts).toEqual([]);
      for (const agent of ['a', 'b'])
        expect(() => service.review(projectId, verdict(id), agent)).toThrow();
      service.review(
        projectId,
        { kind: 'revise', decisionId: id, revision: 1, proposal: proposal('Revised') },
        'a',
      );
      expect(() => service.review(projectId, verdict(id, 2), 'private')).toThrow();
      service.discussionEnded('private');
      service.startDecisionReviews(service.get(projectId), 1, () => true);
      expect(() => service.review(projectId, verdict(id), 'another')).toThrow();
      const rejected = service.review(projectId, verdict(id, 2), 'another')!;
      expect(rejected).toMatchObject({
        status: 'rejected',
        outcome: { mode: 'delegated', sessionId: 'another' },
        comments: [{ sessionId: 'another', text: 'Keep rolling upgrades.' }],
      });
      expect(() => service.review(projectId, verdict(id, 2), 'another')).toThrow();
      expect(alerts).toEqual([]);
      expect(service.get(projectId).design?.sections[0]?.body).toBe('Rolling');
    });

    it.each(['pause', 'mode change', 'end', 'timeout', 'restart'])(
      'returns the review to the owner on %s',
      (cause) => {
        vi.useFakeTimers();
        mode('delegated');
        const { id } = propose();
        expect(waiting()).toEqual([]);
        if (cause === 'pause') mode('delegated', false);
        if (cause === 'mode change') mode('autonomous');
        if (cause === 'end') service.discussionEnded('private');
        if (cause === 'timeout') vi.advanceTimersByTime(10 * 60_000);
        if (cause === 'restart') service.start();
        mode('delegated');
        expect(() => service.review(projectId, verdict(id), 'private')).toThrow();
        expect(waiting()).toEqual([{ kind: 'decision', decisionId: id, revision: 1 }]);
        expect(alerts).toHaveLength(1);
        expect(service.review(projectId, verdict(id))?.status).toBe('rejected');
      },
    );

    it('returns queued reviews to the owner when their authors cannot release any slot', () => {
      service.setAutopilot({
        projectId,
        enabled: true,
        limit: 2,
        prompt: null,
        decisionMode: 'delegated',
      });
      const pending = ['a', 'b'].map((author) => {
        store.updateSession(author, { state: 'starting', hooksSeen: false });
        return service.review(
          projectId,
          { kind: 'propose', proposal: proposal('Choice ' + author) },
          author,
        )!.id;
      });
      service.startDecisionReviews(service.get(projectId), 0, () => false);
      expect(waiting()).toEqual(
        pending.map((decisionId) => ({ kind: 'decision', decisionId, revision: 1 })),
      );
    });

    it('includes a missed review alert on reconnect until the owner decides', () => {
      mode('delegated');
      const { id } = propose();
      service.start();
      expect(service.waiting([], true)).toMatchObject([{ projectId, returnedReviews: alerts }]);
      service.review(projectId, verdict(id));
      expect(service.waiting([], true).flatMap((found) => found.returnedReviews ?? [])).toEqual([]);
    });

    it('keeps an unread discussion answer after an agent decides', async () => {
      mode('delegated');
      const { id } = propose();
      const commentId = await answerQuestion(id, 'Because of compatibility.', 'another');
      service.review(projectId, verdict(id), 'private');
      expect(waiting()).toEqual([{ kind: 'answer', decisionId: id, commentId }]);
    });

    it('lets the owner decide while the reviewer is working', () => {
      mode('delegated');
      const { id } = propose();
      expect(waiting()).toEqual([]);
      service.review(projectId, { kind: 'accept', decisionId: id, revision: 1 });
      expect(() => service.review(projectId, verdict(id), 'private')).toThrow();
      expect(alerts).toEqual([]);
    });
  });

  const planChange = (changes: PlanChange[], sessionId?: string, reason = 'Out of scope') =>
    service.changePlan({ projectId, changes, reason, sessionId });

  /** The owner asks the agent about the decision, and the agent answers. */
  async function answerQuestion(
    decisionId: string,
    text: string,
    agent = 'private',
  ): Promise<string> {
    const question = service
      .review(projectId, { kind: 'comment', decisionId, revision: 1, text: '@agent why?' })!
      .comments.at(-1)!;
    await service.discussions.stop();
    return service
      .review(
        projectId,
        { kind: 'comment', decisionId, revision: 1, text, replyTo: question.id },
        agent,
      )!
      .comments.at(-1)!.id;
  }

  describe('a decision', () => {
    it('alerts when an agent proposes one, and waits until the owner decides', () => {
      const { id } = propose();
      const item = { kind: 'decision', decisionId: id, revision: 1 };
      expect(alerts).toEqual([
        {
          projectId,
          item,
          title: `Cache: decision ${id} waits for you`,
          body: 'Manual upgrades',
        },
      ]);
      expect(waiting()).toEqual([item]);

      service.review(projectId, { kind: 'accept', decisionId: id, revision: 1 });
      expect(waiting()).toEqual([]);
      expect(alerts).toHaveLength(1);
    });

    it('stops waiting when the owner rejects it', () => {
      const { id } = propose();
      service.review(projectId, { kind: 'reject', decisionId: id, revision: 1 });
      expect(waiting()).toEqual([]);
      expect(alerts).toHaveLength(1);
    });

    it('alerts again for a new revision, and only the new revision waits', () => {
      const { id } = propose();
      service.review(
        projectId,
        { kind: 'revise', decisionId: id, revision: 1, proposal: proposal('Opt in', 'Opt in') },
        'a',
      );
      const item = { kind: 'decision', decisionId: id, revision: 2 };
      expect(alerts.slice(1)).toEqual([
        {
          projectId,
          item,
          title: `Cache: decision ${id} has a new revision`,
          body: 'Opt in',
        },
      ]);
      expect(waiting()).toEqual([item]);
    });

    it('names a correction', () => {
      const { id } = propose();
      service.review(projectId, { kind: 'accept', decisionId: id, revision: 1 });
      const correction = service.review(
        projectId,
        {
          kind: 'correct',
          decisionId: id,
          reason: 'The table is old',
          section: {
            sectionId,
            baseRevision: 2,
            title: 'API',
            notes: '',
            body: 'Manual only',
            global: true,
          },
        },
        'a',
      )!;
      expect(alerts.at(-1)).toMatchObject({
        item: { kind: 'decision', decisionId: correction.id, revision: 1 },
        title: `Cache: correction ${correction.id} waits for you`,
        body: 'Correct API',
      });
    });
  });

  describe('a plan change', () => {
    it('alerts when it stops, and waits until the owner drops it', async () => {
      const result = planChange([{ kind: 'remove', stepId }], 'a');
      if (result.applied) throw new Error('the change did not stop');
      const item = { kind: 'planChange', changeId: result.pending.id };
      expect(alerts).toEqual([
        { projectId, item, title: 'Cache: a plan change waits for you', body: 'Out of scope' },
      ]);
      expect(waiting()).toEqual([item]);

      await service.dropChange(result.pending.id);
      expect(waiting()).toEqual([]);
    });

    it('stops waiting when the owner confirms it', async () => {
      const result = planChange([{ kind: 'remove', stepId }], 'a');
      if (result.applied) throw new Error('the change did not stop');
      await service.confirmChange(result.pending.id, 'Agreed');
      expect(waiting()).toEqual([]);
      expect(alerts).toHaveLength(1);
    });

    it('names a step that it touches when the agent gave no reason', () => {
      planChange([{ kind: 'remove', stepId }], 'a', '');
      expect(alerts[0]!.body).toBe('It touches the step "Parser" of Session b.');
    });

    it('does not alert when it lands at once', () => {
      planChange([{ kind: 'add', title: 'Docs', after: null, sessionId: null }], 'a');
      expect(alerts).toEqual([]);
      expect(waiting()).toEqual([]);
    });

    it('does not alert the owner about a change that the owner asked for', () => {
      expect(planChange([{ kind: 'remove', stepId }]).applied).toBe(false);
      expect(alerts).toEqual([]);
    });
  });

  describe('an answer of an agent', () => {
    it('alerts with the first line of the answer, and waits', async () => {
      const { id } = propose();
      alerts.length = 0;
      const commentId = await answerQuestion(id, 'It keeps old caches.\n\nDetails follow.');
      const item = { kind: 'answer', decisionId: id, commentId };
      expect(alerts).toEqual([
        {
          projectId,
          item,
          title: `Cache: your agent answered on decision ${id}`,
          body: 'It keeps old caches.',
        },
      ]);
      expect(waiting()).toEqual([{ kind: 'decision', decisionId: id, revision: 1 }, item]);
    });

    it('stops waiting when the owner writes in the discussion', async () => {
      const { id } = propose();
      await answerQuestion(id, 'It keeps old caches.');
      service.review(projectId, { kind: 'comment', decisionId: id, revision: 1, text: 'Thanks' });
      expect(waiting()).toEqual([{ kind: 'decision', decisionId: id, revision: 1 }]);
    });

    it('stops waiting when the owner decides without a comment', async () => {
      const { id } = propose();
      await answerQuestion(id, 'It keeps old caches.');
      service.review(projectId, { kind: 'accept', decisionId: id, revision: 1 });
      expect(waiting()).toEqual([]);
    });

    it('waits on a decision that the owner accepted before the question', async () => {
      const { id } = propose();
      service.review(projectId, { kind: 'accept', decisionId: id, revision: 1 });
      const commentId = await answerQuestion(id, 'It keeps old caches.');
      expect(waiting()).toEqual([{ kind: 'answer', decisionId: id, commentId }]);
    });

    it('does not alert for a question or a comment of the owner, or a comment of an agent', async () => {
      const { id } = propose();
      alerts.length = 0;
      const comment = { kind: 'comment', decisionId: id, revision: 1 } as const;
      service.review(projectId, { ...comment, text: 'A note' });
      service.review(projectId, { ...comment, text: '@agent why?' });
      service.review(projectId, { ...comment, text: 'I tested it' }, 'a');
      await service.discussions.stop();
      expect(alerts).toEqual([]);
      expect(waiting()).toEqual([{ kind: 'decision', decisionId: id, revision: 1 }]);
    });
  });

  it('sends nothing for the first design or a note that changes no rule', () => {
    service.review(
      projectId,
      { kind: 'clarify', sectionId, baseRevision: 1, notes: 'Example', reason: 'Help' },
      'a',
    );
    expect(alerts).toEqual([]);
    expect(waiting()).toEqual([]);
  });

  it('has nothing that waits in a project that the owner deleted', async () => {
    propose();
    await service.deleteProject(projectId);
    expect(service.waiting([projectId])).toEqual([{ projectId, waiting: [] }]);
  });
});
