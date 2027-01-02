import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GeminiQueue } from '../agents/gemini-queue.ts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_CHANGED_NOTE, proposalNote, type ReviewProposal } from '@sessionhub/protocol';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import type { Notifier } from '../notifier.ts';
import type { SessionService } from '../sessions/session-service.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { ChangeNotes, noteDelivery } from './change-notes.ts';
import type { Identity } from './identity.ts';
import { ProjectService } from './project-service.ts';

const identity: Identity = { memberId: 'm1', deviceSeed: Buffer.alloc(32), devicePublicKey: '00' };
const app = { sessionId: null, confirmed: [] };

describe('change notes', () => {
  let store: Store;
  let notifier: Notifier;
  let projects: ProjectService;
  let notes: ChangeNotes;
  let projectId: string;
  let typed: Array<[string, string]>;
  let tracking: Set<string>;
  let dependencies: Set<string>;
  let hasSlot: boolean;
  let starting: Set<string>;
  /** The sessions whose owner writes a draft. */
  let drafting: Set<string>;
  /** Whether a note reaches the agent. */
  let reached: boolean;

  let queues: Set<string>;
  let delayTyping: boolean;
  let beforeSubmit: (() => void) | undefined;
  let pendingTyping: Array<() => void>;
  const type = (id: string, text: string, ready?: () => boolean) => {
    if (!ready || ready()) typed.push([id, text]);
  };

  beforeEach(() => {
    delayTyping = false;
    beforeSubmit = undefined;
    pendingTyping = [];
    // Only the clock and the timer of a kept note are fake: the change events use setImmediate.
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    store = memoryStore();
    notifier = quietNotifier();
    typed = [];
    tracking = new Set(['a', 'b']);
    dependencies = new Set();
    hasSlot = true;
    starting = new Set();
    drafting = new Set();
    queues = new Set();
    reached = true;
    const sessions = {
      projectWakes: () => ({ canWake: () => hasSlot, reserveWake: () => undefined }),
      tracksTurns: (id: string) => tracking.has(id),
      hasPendingPrompt: (id: string) => starting.has(id),
      agentRunning: () => true,
      refreshAgents: async () => {},
      takesMessage: (id: string) => !drafting.has(id),
      queueOpen: (id: string) => queues.has(id),
      deliverToAgent: async (
        id: string,
        text: string,
        options: { ready?: () => boolean; canSubmit?: () => boolean } = {},
      ) => {
        if (beforeSubmit) {
          if (!options.ready?.()) return false;
          beforeSubmit();
          if (options.canSubmit && !options.canSubmit()) return false;
          typed.push([id, text]);
          return true;
        }
        // The typing waits for the text queued before it, then checks `ready`.
        if (delayTyping) pendingTyping.push(() => type(id, text, options.ready));
        else type(id, text, options.ready);
        return reached;
      },
    } as unknown as SessionService;
    projects = new ProjectService({
      store,
      identity,
      sessions,
      notify: (topic) => notifier.changed(topic),
    });
    notes = new ChangeNotes({
      store,
      projects,
      sessions,
      notifier,
      waitsForDependencies: (id) => dependencies.has(id),
    });
    for (const [id, title] of [
      ['a', 'Plan (Ana)'],
      ['b', 'Export (Sam)'],
      ['x', 'Elsewhere'],
    ] as const)
      store.insertSession(sessionRecord({ id, title, state: 'working', hooksSeen: true }));
    projectId = projects.create({ name: 'Export' }).id;
    for (const sessionId of ['a', 'b'])
      projects.request(projectId, { kind: 'joinSession', sessionId }, app);
  });

  afterEach(() => {
    notes.stop();
    vi.useRealTimers();
  });

  it('defers a project note while the first prompt waits for its turn', async () => {
    store.updateSession('b', { state: 'idle', hooksSeen: false });
    queues.add('b');
    starting.add('b');
    changeByA();
    await notes.run();
    expect(typed).toEqual([]);
    expect(projects.peekNote('b')).toBe(PROJECT_CHANGED_NOTE);
    starting.delete('b');
    await notes.run();
    expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
  });

  it('keeps a change note for the next read while the session waits for dependencies', async () => {
    dependencies.add('b');
    store.updateSession('b', { state: 'waiting' });
    changeByA();
    await notes.run();
    expect(typed).toEqual([]);
    expect(projects.peekNote('b')).toBe(PROJECT_CHANGED_NOTE);
  });

  it.each(['before typing', 'before submit', 'during review'])(
    'defers typing when autopilot is enabled %s and sends the note on pause',
    async (when) => {
      const set = (enabled: boolean) =>
        projects.setAutopilot({ projectId, enabled, limit: 1, prompt: null });
      store.updateSession(
        'b',
        when === 'during review'
          ? { state: 'needs_you', attention: 'Review', attentionKind: 'review' }
          : { state: 'idle' },
      );
      changeByA();
      if (when === 'before submit') beforeSubmit = () => set(true);
      else set(true);
      await notes.run();
      expect(typed).toEqual([]);
      expect(projects.peekNote('b')).toBe(PROJECT_CHANGED_NOTE);
      beforeSubmit = undefined;
      set(false);
      await notes.run();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    },
  );

  it.each([true, false])(
    'defers a project note during CI only with autopilot enabled (%s)',
    async (enabled) => {
      projects.setAutopilot({ projectId, enabled, limit: 2, prompt: null });
      store.updateSession('b', { state: 'waiting', attention: 'CI' });
      changeByA();
      await notes.run();
      expect(typed).toEqual(enabled ? [] : [['b', PROJECT_CHANGED_NOTE]]);
      expect(projects.peekNote('b')).toBe(enabled ? PROJECT_CHANGED_NOTE : null);
    },
  );

  /** A plan change that session `a` asks for: it adds a step named `title`. */
  function changeByA(title = 'Export command') {
    projects.changePlan({
      projectId,
      changes: [{ kind: 'add', title, after: null, sessionId: null }],
      sessionId: 'a',
    });
  }

  /** Runs the change events and the runs that they start, which wait one tick each. */
  const flush = async () => {
    for (let tick = 0; tick < 3; tick += 1) await new Promise((done) => setImmediate(done));
  };

  const setState = (id: string, patch: Partial<SessionRecord>) => store.updateSession(id, patch);

  describe('the note about a proposal', () => {
    let proposal: ReviewProposal;
    const minutes = (count: number) => Date.now() + count * 60_000;
    const early = proposalNote('001', 'proposed');
    const decide = (kind: 'accept' | 'reject', revision = 1) =>
      projects.review(projectId, { kind, decisionId: '001', revision });
    const revise = () =>
      projects.review(
        projectId,
        {
          kind: 'revise',
          decisionId: '001',
          revision: 1,
          proposal: { ...proposal, reason: 'Fewer restarts' },
        },
        'a',
      );

    /** Session `a` proposes to change the section that the step of `b` depends on. */
    beforeEach(() => {
      projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Export',
        sections: [{ id: 'api', title: 'API', notes: '', body: 'Rolling', global: false }],
        links: [
          {
            stepId: 'guide',
            links: { sectionIds: ['api'], decisionIds: [], files: [] },
            reason: 'Write the guide',
          },
        ],
        steps: [{ id: 'guide', title: 'Guide', sessionId: 'b' }],
        phases: [],
      });
      const { id: sectionId } = projects.get(projectId).design!.sections[0]!;
      proposal = {
        title: 'Secret title',
        reason: 'Secret reason',
        alternatives: '',
        consequences: '',
        sections: [
          { sectionId, baseRevision: 1, title: 'API', notes: '', body: 'Manual', global: false },
        ],
        plan: [],
        links: [],
      };
      expect(projects.takeNote('b', Date.now())).toContain('read_change');
      projects.review(projectId, { kind: 'propose', proposal }, 'a');
    });

    it('goes once to the session with the affected step, with ids only', () => {
      expect(projects.takeNote('a', minutes(1))).toBeNull();
      expect(projects.takeNote('b', minutes(1))).toBe(early);
      expect(early).not.toContain('Secret');
      expect(projects.takeNote('b', minutes(2))).toBeNull();
    });

    it('keeps the answer when autopilot fills the last slot before submission', async () => {
      decide('accept');
      const answerId = projects.updates.next('b')!.changeId;
      store.updateSession('b', { agentSessionId: 'original' });
      projects.updates.markAnswer('b', projectId, answerId);
      vi.setSystemTime(minutes(1));
      setState('b', { state: 'idle' });
      projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
      beforeSubmit = () => {
        hasSlot = false;
      };
      await notes.run();
      await flush();
      expect(typed).toEqual([]);
      expect(projects.updates.next('b')?.changeId).toBe(answerId);
      beforeSubmit = undefined;
      hasSlot = true;
      await notes.run();
      expect(typed).toEqual([['b', expect.stringContaining(`change_id: "${answerId}"`)]]);
    });

    it('waits for the minute between two notes', () => {
      expect(projects.takeNote('b', Date.now() + 59_000)).toBeNull();
      expect(projects.takeNote('b', minutes(1))).toBe(early);
    });

    it('is not typed into an idle session', async () => {
      setState('b', { state: 'idle' });
      vi.setSystemTime(minutes(1));
      expect(projects.changedSessions()).toEqual([]);
      await notes.run();
      await flush();
      expect(typed).toEqual([]);
      expect(projects.takeNote('b', Date.now())).toBe(early);
    });

    it('goes once when a new revision comes before the delivery', () => {
      revise();
      expect(projects.takeNote('b', minutes(1))).toBe(early);
      expect(projects.takeNote('b', minutes(2))).toBeNull();
    });

    it('goes again when a new revision follows the delivery', () => {
      projects.takeNote('b', minutes(1));
      revise();
      expect(projects.takeNote('b', minutes(2))).toBe(early);
    });

    it.each([false, true])(
      'gives way to the change note when the owner accepts, delivered before: %s',
      (delivered) => {
        if (delivered) projects.takeNote('b', minutes(1));
        decide('accept');
        expect(projects.takeNote('b', minutes(2))).toContain('Decision 001 affects your work');
        expect(projects.takeNote('b', minutes(3))).toBeNull();
      },
    );

    it.each([true, false])(
      'closes an earlier warning after an autonomous revision drops the affected section (warned %s)',
      (warned) => {
        if (warned) expect(projects.takeNote('b', minutes(1))).toBe(early);
        projects.setAutopilot({
          projectId,
          enabled: true,
          limit: 1,
          prompt: null,
          decisionMode: 'autonomous',
        });
        const result = projects.review(
          projectId,
          {
            kind: 'revise',
            decisionId: '001',
            revision: 1,
            proposal: {
              ...proposal,
              sections: [
                {
                  sectionId: 'storage',
                  baseRevision: 0,
                  title: 'Storage',
                  notes: '',
                  body: 'Local',
                  global: false,
                },
              ],
            },
          },
          'a',
        );
        expect(result?.status).toBe('accepted');
        expect(result?.affected).not.toContain('b');
        const note = projects.takeNote('b', minutes(2));
        if (warned) expect(note).toContain('Decision 001 was accepted');
        else expect(note).toBeNull();
        expect(projects.takeNote('b', minutes(3))).toBeNull();
      },
    );

    it('is followed by the rejection', () => {
      projects.takeNote('b', minutes(1));
      decide('reject');
      expect(projects.takeNote('b', minutes(2))).toBe(proposalNote('001', 'rejected'));
      expect(projects.takeNote('b', minutes(3))).toBeNull();
    });

    it('is dropped without a word when the owner rejects before the delivery', () => {
      decide('reject');
      expect(projects.takeNote('b', minutes(1))).toBeNull();
    });

    it('does not follow a session that left the project', () => {
      projects.request(projectId, { kind: 'leaveSession', sessionId: 'b' }, app);
      expect(projects.takeNote('b', minutes(1))).toBeNull();
    });

    it('does not stop the retry of a typed note', () => {
      changeByA();
      const delivery = projects.claimNote('b', minutes(1))!;
      expect(projects.takeNote('b', minutes(2))).toBe(early);
      delivery.retry();
      expect(projects.peekNote('b')).toBe(delivery.text);
    });
  });

  describe('takeNote', () => {
    it('gives the note once to each other session of the project', () => {
      changeByA();
      expect(projects.takeNote('b', Date.now())).toBe(PROJECT_CHANGED_NOTE);
      expect(projects.takeNote('b', Date.now())).toBeNull();
      expect(projects.takeNote('a', Date.now())).toBeNull();
      expect(projects.takeNote('x', Date.now())).toBeNull();
    });

    it('gives one note for two changes within 60 seconds, and the next after them', () => {
      changeByA('Export command');
      expect(projects.takeNote('b', Date.now())).toBe(PROJECT_CHANGED_NOTE);
      changeByA('Import command');
      expect(projects.takeNote('b', Date.now() + 59_000)).toBeNull();
      expect(projects.takeNote('b', Date.now() + 60_000)).toBe(PROJECT_CHANGED_NOTE);
    });

    it('gives no note to a session that left the project after the change', () => {
      changeByA();
      projects.request(projectId, { kind: 'leaveSession', sessionId: 'b' }, app);
      expect(projects.changedSince('b')).toBe(false);
      expect(projects.takeNote('b', Date.now())).toBeNull();
    });

    it('holds no text of the change', () => {
      changeByA('Secret step');
      expect(projects.takeNote('b', Date.now())).not.toContain('Secret step');
    });

    it('gives no note after the session read the project', () => {
      changeByA();
      projects.markRead('b');
      expect(projects.takeNote('b', Date.now())).toBeNull();
    });
  });

  describe('noteDelivery', () => {
    const delivery = (patch: Partial<SessionRecord>) =>
      noteDelivery(sessionRecord({ id: 's', hooksSeen: true, ...patch }), store);

    it('sends to an idle or waiting session, and while a review shows', () => {
      expect(delivery({ state: 'idle' })).toBe('send');
      expect(delivery({ state: 'waiting' })).toBe('send');
      expect(delivery({ state: 'needs_you', attentionKind: 'review' })).toBe('send');
    });

    it('keeps the note while a turn runs, or a question or a permission prompt waits', () => {
      expect(delivery({ state: 'working' })).toBe('keep');
      expect(delivery({ state: 'starting' })).toBe('keep');
      expect(delivery({ state: 'needs_you', attentionKind: 'question' })).toBe('keep');
      expect(delivery({ state: 'needs_you', attentionKind: 'permission' })).toBe('keep');
    });

    it('drops the note for an ended or archived session', () => {
      expect(delivery({ state: 'ended' })).toBe('drop');
      expect(delivery({ state: 'archived' })).toBe('drop');
    });
  });

  describe('typed notes', () => {
    function geminiQueue(conversationId: string) {
      setState('b', {
        state: 'idle',
        agent: 'gemini',
        agentSessionId: 'original',
        hooksSeen: true,
      });
      const status = {
        conversationId,
        transcriptPath: join(mkdtempSync(join(tmpdir(), 'note-')), 'log'),
        searchPath: '/bin',
      };
      writeFileSync(status.transcriptPath, '');
      const send = vi.fn(async (_item: { id: string; text: string }) => true);
      const open = () => new GeminiQueue(store, () => status, vi.fn(), process.env, send);
      const queue = open();
      const sessions = {
        tracksTurns: () => true,
        refreshAgents: async () => {},
        agentRunning: () => true,
        queueOpen: () => true,
        hasPendingPrompt: () => false,
        takesMessage: () => true,
        deliverToAgent: queue.enqueue.bind(queue),
      } as unknown as SessionService;
      notes = new ChangeNotes({ store, projects, sessions, notifier });
      return { queue, status, send, open };
    }

    it('queues only one project note while Gemini shows a fork', async () => {
      const { queue, status, send } = geminiQueue('fork');
      changeByA();
      for (let i = 0; i < 4; i++) await notes.run();
      await queue.settle();
      expect(queue.pending('b')?.count).toBe(1);
      status.conversationId = 'original';
      queue.wake('b');
      await queue.settle();
      expect(send).toHaveBeenCalledOnce();
      expect(queue.pending('b')).toBeUndefined();
    });

    it('sends a later plan change after Gemini confirms the interrupted design update', async () => {
      const { queue, status, send } = geminiQueue('original');
      writeFileSync(status.transcriptPath, '{}\n');
      send.mockResolvedValueOnce(false);
      projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Export',
        sections: [{ id: 'api', title: 'API', notes: '', body: 'Export to CSV', global: true }],
        links: [],
        steps: [],
        phases: [],
      });
      await notes.run();
      await queue.settle();
      const { id } = queue.pending('b')!;
      queue.finishSession('b');
      await flush();
      changeByA();
      vi.advanceTimersByTime(60_000);
      await notes.run();
      await queue.settle();
      queue.retry('b', id);
      await queue.settle();
      expect(send).toHaveBeenCalledTimes(3);
      expect(send.mock.calls[1]![0].id).toBe(id);
      expect(send.mock.calls[2]![0].id).not.toBe(id);
      expect(send.mock.calls[2]![0].text).toContain(PROJECT_CHANGED_NOTE);
      expect(projects.peekNote('b')).toBeNull();
    });

    it.each([
      { stage: 'queued', rejoin: false },
      { stage: 'unconfirmed', rejoin: false },
      { stage: 'unconfirmed', rejoin: true },
    ])(
      'sends an identical note after a project switch ($stage, rejoin $rejoin)',
      async ({ stage, rejoin }) => {
        const { queue, status, send } = geminiQueue(stage === 'queued' ? 'fork' : 'original');
        if (stage === 'unconfirmed') send.mockResolvedValueOnce(false);
        notes.start();
        changeByA();
        await flush();
        await queue.settle();
        const old = queue.pending('b')!;
        expect(old.state).toBe(stage === 'queued' ? 'waiting' : 'uncertain');

        const next = rejoin ? projectId : projects.create({ name: 'Import' }).id;
        projects.request(projectId, { kind: 'leaveSession', sessionId: 'b' }, app);
        projects.request(next, { kind: 'joinSession', sessionId: 'b' }, app);
        projects.changePlan({
          projectId: next,
          changes: [{ kind: 'add', title: 'Import command', after: null, sessionId: null }],
        });
        await flush();
        expect(projects.peekNote('b')).toBe(PROJECT_CHANGED_NOTE);
        send.mockClear();
        status.conversationId = 'original';
        if (stage === 'queued') queue.wake('b');
        else {
          writeFileSync(status.transcriptPath, '{}\n');
          queue.retry('b', old.id);
        }
        await queue.settle();
        await flush();
        await queue.settle();

        expect(send).toHaveBeenCalledOnce();
        expect(send.mock.calls[0]![0].id).not.toBe(old.id);
        expect(projects.peekNote('b')).toBeNull();
        expect(queue.pending('b')).toBeUndefined();
      },
    );

    it.each(['retry', 'read', 'confirmed', 'autopilot'])(
      'rechecks a project update after restart (%s)',
      async (action) => {
        const { queue, status, send, open } = geminiQueue('original');
        send.mockResolvedValueOnce(false);
        projects.review(projectId, {
          kind: 'publish',
          requestId: 'first',
          summary: 'Export',
          sections: [{ id: 'api', title: 'API', notes: '', body: 'Export to CSV', global: true }],
          links: [],
          steps: [],
          phases: [],
        });
        const update = projects.updates.next('b')!;
        await notes.run();
        await queue.settle();
        expect(send).toHaveBeenCalledOnce();
        notes.stop();
        await queue.stop();
        if (action === 'read') projects.updates.read(projectId, 'b', update.changeId);
        writeFileSync(
          status.transcriptPath,
          action === 'confirmed'
            ? JSON.stringify({
                type: 'USER_INPUT',
                source: 'USER_EXPLICIT',
                status: 'DONE',
                content: '<USER_REQUEST>\n' + send.mock.calls[0]![0].text + '\n</USER_REQUEST>',
              }) + '\n'
            : '{}\n',
        );
        const reopened = open();
        reopened.wake('b');
        await reopened.settle();
        if (action !== 'confirmed') {
          expect(reopened.pending('b')?.state).toBe('uncertain');
          if (action === 'autopilot') {
            projects.setAutopilot({ projectId, enabled: true, limit: 1, prompt: null });
            reopened.retry('b', reopened.pending('b')!.id);
            await reopened.settle();
            expect(send).toHaveBeenCalledOnce();
            expect(projects.updates.unread('b')).toContain(update.changeId);
            projects.setAutopilot({ projectId, enabled: false, limit: 1, prompt: null });
          }
          reopened.retry('b', reopened.pending('b')!.id);
          await reopened.settle();
        }
        expect(reopened.pending('b')).toBeUndefined();
        expect(send).toHaveBeenCalledTimes(action === 'retry' || action === 'autopilot' ? 2 : 1);
        expect(projects.updates.next('b')).toBeUndefined();
      },
    );

    it('releases an unsubmitted pointer before the daemon closes the store', async () => {
      setState('b', { state: 'idle' });
      projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Export',
        sections: [{ id: 'api', title: 'API', notes: '', body: 'Export to CSV', global: true }],
        links: [],
        steps: [],
        phases: [],
      });
      const pointer = projects.peekNote('b');
      expect(pointer).toContain('read_change');
      let due: string | null = null;
      beforeSubmit = () => {
        notes.stop();
        due = projects.peekNote('b');
      };
      await notes.run();
      await flush();
      expect(due).toBe(pointer);
      expect(typed).toEqual([]);
      expect(projects.takeNote('b', Date.now())).toBe(pointer);
    });

    it('can retry a delayed pointer after another note went through the hook', () => {
      projects.review(projectId, {
        kind: 'publish',
        requestId: 'first',
        summary: 'Export',
        sections: [{ id: 'api', title: 'API', notes: '', body: 'Export to CSV', global: true }],
        links: [],
        steps: [],
        phases: [],
      });
      const delivery = projects.claimNote('b', Date.now())!;
      expect(delivery.text).toContain('read_change');
      changeByA();
      expect(projects.takeNote('b', Date.now() + 60_000)).toBe(PROJECT_CHANGED_NOTE);
      delivery.retry();
      expect(projects.peekNote('b')).toBe(delivery.text);
      expect(projects.takeNote('b', Date.now() + 61_000)).toBeNull();
    });

    it.each(['design', 'plan'])(
      'cancels the queued %s note when the session leaves before Enter',
      async (kind) => {
        setState('b', { state: 'idle' });
        if (kind === 'plan') changeByA();
        else
          projects.review(projectId, {
            kind: 'publish',
            requestId: 'first',
            summary: 'Export',
            sections: [{ id: 'api', title: 'API', notes: '', body: 'Export to CSV', global: true }],
            links: [],
            steps: [],
            phases: [],
          });
        const leave = vi.fn(() => {
          projects.request(projectId, { kind: 'leaveSession', sessionId: 'b' }, app);
          projects.request(projectId, { kind: 'joinSession', sessionId: 'b' }, app);
        });
        beforeSubmit = leave;
        await notes.run();
        await flush();
        expect(leave).toHaveBeenCalledOnce();
        expect(typed).toEqual([]);
        expect(projects.peekNote('b')).toBeNull();
      },
    );

    it('types the note into an idle session when a change lands', async () => {
      notes.start();
      setState('b', { state: 'idle' });
      changeByA();
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
      expect(projects.changedSince('b')).toBe(false);
    });

    it('sends the note to a session without a hook only when its queue is open', async () => {
      notes.start();
      setState('b', { state: 'idle', hooksSeen: false });
      changeByA();
      await flush();
      expect(typed).toEqual([]);
      queues.add('b');
      notifier.changed('sessions', 'b');
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    });

    it('keeps the note due when it does not reach the agent', async () => {
      notes.start();
      setState('b', { state: 'idle' });
      reached = false;
      changeByA();
      await flush();
      expect(projects.changedSince('b')).toBe(true);
      reached = true;
      notifier.changed('sessions', 'b');
      await flush();
      expect(projects.changedSince('b')).toBe(false);
    });

    it('keeps the note while the owner writes a draft', async () => {
      notes.start();
      setState('b', { state: 'idle' });
      drafting.add('b');
      changeByA();
      await flush();
      expect(typed).toEqual([]);
      drafting.clear();
      notifier.changed('sessions', 'b');
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    });

    it('types nothing while a question waits, and the note once the session is idle', async () => {
      notes.start();
      setState('b', { state: 'needs_you', attention: 'Merge it?', attentionKind: 'question' });
      changeByA();
      await flush();
      expect(typed).toEqual([]);
      setState('b', { state: 'idle', attention: null });
      notifier.changed('sessions', 'b');
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    });

    it('types a kept note when its 60 seconds end, with no other event', async () => {
      notes.start();
      changeByA('Export command');
      expect(projects.takeNote('b', Date.now())).toBe(PROJECT_CHANGED_NOTE);
      changeByA('Import command');
      await vi.advanceTimersByTimeAsync(10_000);
      setState('b', { state: 'idle' });
      notifier.changed('sessions', 'b');
      await flush();
      expect(typed).toEqual([]);
      await vi.advanceTimersByTimeAsync(50_000);
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    });

    it('types no note into a session whose agent does not report its turns', async () => {
      notes.start();
      tracking.delete('b');
      setState('b', { state: 'idle' });
      changeByA();
      await flush();
      expect(typed).toEqual([]);
      expect(projects.changedSince('b')).toBe(true);
    });

    it('types nothing into an archived session', async () => {
      notes.start();
      setState('b', { state: 'archived' });
      changeByA();
      await flush();
      expect(typed).toEqual([]);
    });

    it('keeps a note whose queued typing comes after a new turn started', async () => {
      notes.start();
      delayTyping = true;
      setState('b', { state: 'idle' });
      changeByA();
      await flush();
      setState('b', { state: 'working' });
      for (const typing of pendingTyping) typing();
      expect(typed).toEqual([]);
      expect(projects.changedSince('b')).toBe(true);
    });

    it('types nothing into a held session until its release', async () => {
      notes.start();
      notes.hold('b');
      setState('b', { state: 'idle' });
      changeByA();
      await flush();
      expect(typed).toEqual([]);
      notes.release('b');
      await flush();
      expect(typed).toEqual([['b', PROJECT_CHANGED_NOTE]]);
    });
  });
});
