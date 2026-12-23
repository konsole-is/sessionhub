import { describe, expect, it } from 'vitest';
import {
  defaultConfig,
  type Config,
  type GitAlert,
  type HostComment,
  type WaitingEntry,
} from '@sessionhub/protocol';
import { FakeCodeHost, prRead } from '../../test/fake-code-host.ts';
import { memoryStore, quietNotifier, sessionRecord } from '../../test/helpers.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { Alerts, alertId, alertsDue, alertText } from './alerts.ts';
import { ReviewService } from './review-service.ts';

const PR = 'https://github.com/acme/widgets/pull/5';
const KEY = 'github:acme/widgets#5';

const waiting = (patch: Partial<WaitingEntry> = {}): WaitingEntry => ({
  kind: 'comment',
  id: 'IC_9',
  threadId: null,
  author: { login: 'erin', bot: false },
  at: 1,
  ...patch,
});

describe('alertsDue', () => {
  it('alerts each waiting entry once while auto-fix is off', () => {
    const entries = [waiting(), waiting({ kind: 'conflict', id: 'conflict', author: null })];
    expect(alertsDue(entries, new Set(), false)).toEqual(entries);
    expect(alertsDue(entries, new Set([alertId(entries[0]!)]), false)).toEqual([entries[1]]);
  });

  it('alerts only a question of the session while auto-fix is on', () => {
    const asked = waiting({ id: 'IC_8', question: 'Go ahead?', askedAt: 5 });
    expect(alertsDue([waiting(), asked], new Set(), true)).toEqual([asked]);
  });

  it('does not repeat a question when a new reply changes the last comment of the thread', () => {
    const question = waiting({ kind: 'thread', threadId: 'T1', question: 'Go ahead?', askedAt: 5 });
    expect(alertsDue([{ ...question, id: 'later' }], new Set([alertId(question)]), false)).toEqual(
      [],
    );
  });

  it('alerts a new question about an entry whose earlier alert was sent', () => {
    const sent = new Set([alertId(waiting()), alertId(waiting({ question: 'A?', askedAt: 5 }))]);
    expect(alertsDue([waiting({ question: 'B?', askedAt: 9 })], sent, false)).toHaveLength(1);
  });
});

describe('alertText', () => {
  const detail = prRead().detail;
  const comment = detail.comments.at(-1)!;

  it('names who commented, with the first line of the comment', () => {
    expect(
      alertText('acme/widgets #5', detail, [waiting({ id: comment.id, author: comment.author })]),
    ).toEqual({
      title: `acme/widgets #5: ${comment.author.login} commented`,
      body: comment.body.trim().split('\n')[0],
    });
  });

  it('gives the question of the session', () => {
    expect(
      alertText('acme/widgets #5', detail, [waiting({ question: 'Go ahead?\nIt is big.' })]),
    ).toEqual({ title: 'acme/widgets #5: the session asks you', body: 'Go ahead?' });
  });

  it('counts several entries in one notification', () => {
    expect(
      alertText('acme/widgets #5', detail, [waiting(), waiting({ id: 'IC_8', question: 'Go?' })]),
    ).toEqual({
      title: 'acme/widgets #5: 2 new entries wait for you',
      body: '1 with a question of the session.',
    });
  });
});

const comment = (id: string, body: string): HostComment => ({
  id,
  author: { login: 'erin', bot: false },
  body,
  createdAt: Date.now() + 1000,
  editedAt: null,
});

async function setup() {
  const store = memoryStore();
  store.insertSession(sessionRecord({ id: 'A', cwd: '/nowhere' }));
  store.addArtifact('A', { kind: 'pr', title: '#5', url: PR });
  const code = new FakeCodeHost();
  const notifier = quietNotifier();
  const settings: Config = defaultConfig();
  const config = () => settings;
  const reviews = new ReviewService({ store, notifier, config, hosts: new HostRegistry([code]) });
  const sent: GitAlert[] = [];
  const alerts = new Alerts({ store, reviews, notifier, config, send: (a) => sent.push(a) });
  const add = async (...comments: HostComment[]) => {
    const read = prRead();
    code.answer = () => ({
      ...read,
      detail: { ...read.detail, comments: [...read.detail.comments, ...comments] },
    });
    await reviews.poll(true);
  };
  return { store, reviews, settings, alerts, sent, add };
}

describe('Alerts', () => {
  it('alerts nothing that waited at its first run, then each new entry once', async () => {
    const { reviews, alerts, sent, add } = await setup();
    await reviews.poll(false);
    alerts.run();
    expect(sent).toEqual([]);
    await add(comment('IC_new', 'Please rename it.\nThanks.'));
    alerts.run();
    alerts.run();
    expect(sent).toEqual([
      {
        sessionId: 'A',
        key: KEY,
        entry: { kind: 'comment', id: 'IC_new', threadId: null },
        title: 'acme/widgets #5: erin commented',
        body: 'Please rename it.',
      },
    ]);
  });

  it('waits for the first read before it records what waits', async () => {
    const { reviews, alerts, sent, store, add } = await setup();
    alerts.run();
    expect(store.value('alerts')).toBeNull();
    await reviews.poll(false);
    alerts.run();
    await add(comment('IC_new', 'Rename it.'));
    alerts.run();
    expect(sent.map((alert) => alert.entry.id)).toEqual(['IC_new']);
  });

  it('alerts nothing while notifications are off, nor what came meanwhile once they are on', async () => {
    const { reviews, alerts, sent, settings, add } = await setup();
    await reviews.poll(false);
    alerts.run();
    settings.reviews.notifications.enabled = false;
    await add(comment('IC_new', 'Rename it.'));
    alerts.run();
    settings.reviews.notifications.enabled = true;
    alerts.run();
    expect(sent).toEqual([]);
  });

  it('recognizes a question already announced under the last comment id before an upgrade', async () => {
    const { reviews, alerts, sent, store } = await setup();
    await reviews.poll(false);
    alerts.run();
    const last = prRead()
      .detail.threads.find((thread) => thread.id === 'T1')!
      .comments.at(-1)!;
    const at = Date.now() + 1;
    store.setHostQuestion(KEY, 'T1', 'Keep it?', at);
    store.addHostAlerts(KEY, [`question:${last.id}:${at}`], at);
    alerts.run();
    expect(sent).toEqual([]);
  });

  it('alerts only questions of the session while auto-fix is on', async () => {
    const { reviews, alerts, sent, settings, add, store } = await setup();
    await reviews.poll(false);
    alerts.run();
    settings.reviews.autoFix = true;
    await add(comment('IC_new', 'Rename it.'));
    alerts.run();
    expect(sent).toEqual([]);
    store.setHostQuestion(KEY, 'IC_new', 'Rename the public API too?', Date.now());
    alerts.run();
    expect(sent).toMatchObject([
      { title: 'acme/widgets #5: the session asks you', body: 'Rename the public API too?' },
    ]);
  });
});
