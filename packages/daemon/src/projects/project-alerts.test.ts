import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlanChange, ProjectAlert, ReviewProposal } from '@sessionhub/protocol';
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
    const sessions = {
      // Plays the agent of a discussion: its session starts and stays at work.
      create: async (
        _params: unknown,
        _source: string,
        options: { beforeLaunch: (record: { id: string }) => Promise<void> },
      ) => {
        const agent = sessionRecord({ id: 'private', hooksSeen: true });
        store.insertSession(agent);
        await options.beforeLaunch(agent);
        return agent;
      },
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
    await service.discussions.stop();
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

  const propose = (title = 'Manual upgrades') =>
    service.review(projectId, { kind: 'propose', proposal: proposal(title) }, 'a')!;

  const planChange = (changes: PlanChange[], sessionId?: string, reason = 'Out of scope') =>
    service.changePlan({ projectId, changes, reason, sessionId });

  /** The owner asks the agent about the decision, and the agent answers. */
  async function answerQuestion(decisionId: string, text: string): Promise<string> {
    const question = service
      .review(projectId, { kind: 'comment', decisionId, revision: 1, text: '@agent why?' })!
      .comments.at(-1)!;
    await service.discussions.stop();
    return service
      .review(
        projectId,
        { kind: 'comment', decisionId, revision: 1, text, replyTo: question.id },
        'private',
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
