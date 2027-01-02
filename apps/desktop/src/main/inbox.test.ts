import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ParamsOf, ProjectAlertItem } from '@sessionhub/protocol';
import { Inbox, isCurrentPopup } from './inbox.ts';

const alert = {
  title: 'Review',
  body: 'Please check',
  sessionId: 's',
  key: 'repo#1',
  entry: { kind: 'thread' as const, id: 'reply', threadId: 'thread' },
};

it('keeps a session prompt alongside Git alerts after restart', ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, () => {});
  inbox.receive(alert);
  const id = inbox.receive({ sessionId: 's', title: 'Search', body: 'Which branch?' });
  expect(new Inbox(file, () => {}).list()).toMatchObject([
    { id, read: false, body: 'Which branch?', source: { kind: 'session', sessionId: 's' } },
    { source: { kind: 'git' } },
  ]);
});

it('keeps separate alerts for the same thread and marks only the requested ones across restarts', ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const changed = vi.fn();
  const inbox = new Inbox(file, changed);
  const first = inbox.receive(alert);
  const second = inbox.receive(alert);
  inbox.mark([first], true);
  const restored = new Inbox(file, changed);
  expect(restored.list()).toMatchObject([
    {
      id: second,
      read: false,
      source: { kind: 'git', sessionId: 's', key: alert.key, entry: alert.entry },
    },
    { id: first, read: true },
  ]);
  expect(changed).toHaveBeenLastCalledWith(restored.list());
  restored.mark([first], false);
  expect(new Inbox(file, changed).list().every((n) => !n.read)).toBe(true);
});

it('marks every reply in a resolved discussion as read and keeps other notices unread', ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const changed = vi.fn();
  const inbox = new Inbox(file, changed);
  const first = inbox.receive(alert);
  const next = inbox.receive({ ...alert, entry: { ...alert.entry, id: 'later' } });
  const otherItem = inbox.receive({ ...alert, key: 'repo#2' });
  const otherThread = inbox.receive({ ...alert, entry: { ...alert.entry, threadId: 'other' } });
  const prompt = inbox.receive({ sessionId: 's', title: 'Search', body: 'Which branch?' });

  inbox.markDiscussionRead({ key: alert.key, ref: 'thread' });

  const saved = new Inbox(file, changed).list();
  expect(saved).toMatchObject([
    { id: prompt, read: false },
    { id: otherThread, read: false },
    { id: otherItem, read: false },
    { id: next, read: true },
    { id: first, read: true },
  ]);
  expect(changed).toHaveBeenLastCalledWith(saved);
});

it('clears a Git question after an agent answers it and leaves other requests alone', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, vi.fn());
  const question = { ...alert, entry: { ...alert.entry, askedAt: 10 } };
  const first = inbox.receive(question);
  const other = inbox.receive({ ...question, key: 'other' });
  const prompt = inbox.receive({ sessionId: 's', title: 'Build', body: 'Continue?' });
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: false }]);
  expect(new Inbox(file, vi.fn()).list()).toMatchObject([
    { id: prompt, read: false },
    { id: other, read: false },
    { id: first, read: true },
  ]);
});

it('replaces an unread thread alert with its question and keeps other grouped entries actionable', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), vi.fn());
  const question = { ...alert.entry, askedAt: 10 };
  const other = { kind: 'comment' as const, id: 'other', threadId: null };
  inbox.receive(alert);
  const id = inbox.receive({ ...alert, entry: question, entries: [question, other] });
  expect(isCurrentPopup(inbox.list(), id, alert)).toBe(true);
  expect(inbox.list().filter((n) => !n.read)).toHaveLength(1);
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [other], offline: false }]);
  expect(isCurrentPopup(inbox.list(), id, alert)).toBe(false);
  expect(inbox.list()[0]).toMatchObject({
    read: false,
    source: { entry: other },
    title: 'repo#1: 1 entry waits for you',
    body: 'In the Git tab.',
  });
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: false }]);
  expect(inbox.list().every((n) => n.read)).toBe(true);
});

it('offers the remaining question on its own after restoring a group from disk', ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const question = { ...alert.entry, askedAt: 10, question: 'Ship it?' };
  const other = { kind: 'comment' as const, id: 'other', threadId: null };
  new Inbox(file, vi.fn()).receive({ ...alert, entry: question, entries: [other, question] });
  const inbox = new Inbox(file, vi.fn());
  inbox.markDiscussionRead({ key: alert.key, ref: 'other' });
  expect(inbox.list()[0]).toMatchObject({ body: 'Ship it?', source: { entry: question } });
  expect(inbox.list()[0]!.source).not.toHaveProperty('entries');
});

it('applies overlapping reads to the remaining entries of the same notice', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), vi.fn());
  const other = { kind: 'comment' as const, id: 'other', threadId: null };
  inbox.receive({ ...alert, entries: [alert.entry, other] });
  await Promise.all([
    inbox.syncGit(async () => [{ key: alert.key, waiting: [other], offline: false }]),
    inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: false }]),
  ]);
  expect(inbox.list()[0]?.read).toBe(true);
});

it('reconciles an archived session’s notice by item when another session takes over', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), vi.fn());
  inbox.receive({ ...alert, sessionId: 'old', entry: { ...alert.entry, askedAt: 10 } });
  await inbox.syncGit(async (keys) => {
    expect(keys).toEqual([alert.key]);
    return [{ key: alert.key, waiting: [], offline: false }];
  });
  expect(inbox.list()[0]?.read).toBe(true);
});

it('keeps ordinary feedback unread until the host can identify what waits', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), vi.fn());
  inbox.receive(alert);
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: true }]);
  expect(inbox.list()[0]?.read).toBe(false);
});

it('clears a saved unversioned notice offline without clearing a newer question', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  new Inbox(file, vi.fn()).receive({
    ...alert,
    title: 'repo #1: the session asks you',
    body: 'Ship it?',
  });
  const inbox = new Inbox(file, vi.fn());
  inbox.markDiscussionRead({ key: alert.key, ref: 'thread', askedAt: 10 });
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: true }]);
  expect(inbox.list()[0]?.read).toBe(true);
  inbox.receive({ ...alert, entry: { ...alert.entry, askedAt: 20 } });
  inbox.markDiscussionRead({ key: alert.key, ref: 'thread', askedAt: 10 });
  expect(inbox.list()[0]?.read).toBe(false);
});

it('keeps a new reply unread when it arrives during question resolution', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, vi.fn());
  const question = inbox.receive({ ...alert, entry: { ...alert.entry, askedAt: 10 } });
  const before = inbox.list();
  const reply = { ...alert.entry, id: 'later' };
  const newer = inbox.receive({ ...alert, entry: reply });
  inbox.markDiscussionRead({ key: alert.key, ref: 'thread', askedAt: 10 }, before);
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [reply], offline: false }]);
  expect(new Inbox(file, vi.fn()).list()).toMatchObject([
    { id: newer, read: false },
    { id: question, read: true },
  ]);
});

it('leaves existing replies to Git when clearing a question from the same thread', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const saved = new Inbox(file, vi.fn());
  const question = saved.receive({ ...alert, entry: { ...alert.entry, askedAt: 10 } });
  const reply = { ...alert.entry, id: 'later' };
  const newer = saved.receive({ ...alert, entry: reply });
  const inbox = new Inbox(file, vi.fn());
  inbox.markDiscussionRead({ key: alert.key, ref: 'thread', askedAt: 10 });
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [reply], offline: false }]);
  expect(inbox.list()).toMatchObject([
    { id: newer, read: false },
    { id: question, read: true },
  ]);
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [], offline: false }]);
  expect(inbox.list().every((n) => n.read)).toBe(true);
});

it('retires a legacy group after a terminal answer even when a reply still waits', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  new Inbox(file, vi.fn()).receive({
    ...alert,
    title: 'repo #1: 2 new entries wait for you',
    body: '1 with a question of the session.',
  });
  const inbox = new Inbox(file, vi.fn());
  const reply = { ...alert.entry, id: 'later' };
  await inbox.syncGit(async () => [
    { key: alert.key, waiting: [{ ...reply, askedAt: 10 }], offline: true },
  ]);
  expect(inbox.list()[0]?.read).toBe(false);
  await inbox.syncGit(async () => [{ key: alert.key, waiting: [reply], offline: false }]);
  expect(inbox.list()[0]?.read).toBe(true);
});

it('matches a discussion without a thread by its entry id', ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), () => {});
  const comment = inbox.receive({
    ...alert,
    entry: { kind: 'comment', id: 'comment', threadId: null },
  });
  const conflict = inbox.receive({
    ...alert,
    entry: { kind: 'conflict', id: 'conflict', threadId: null },
  });

  inbox.markDiscussionRead({ key: alert.key, ref: 'comment' });

  expect(inbox.list()).toMatchObject([
    { id: conflict, read: false },
    { id: comment, read: true },
  ]);
});

it.for([false, true])(
  'restores the latest 500 alerts in order with read states when the oldest had read=%s',
  (oldestRead, { onTestFinished }) => {
    const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, 'notifications.json');
    const inbox = new Inbox(file, () => {});
    const ids = Array.from({ length: 500 }, () => inbox.receive(alert));
    const read = [ids[1]!, ids[499]!];
    if (oldestRead) inbox.mark([ids[0]!], true);
    inbox.mark(read, true);
    expect(inbox.list().map((n) => n.id)).toEqual(ids.toReversed());

    const newest = inbox.receive(alert);
    const expected = [newest, ...ids.slice(1).reverse()].map((id) => ({
      id,
      read: read.includes(id),
    }));
    expect(inbox.list()).toMatchObject(expected);
    expect(new Inbox(file, () => {}).list()).toMatchObject(expected);
  },
);

it('skips damaged rows without losing the other destinations', ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, vi.fn());
  inbox.receive(alert);
  writeFileSync(file, JSON.stringify([null, ...inbox.list(), { source: {} }]));
  expect(new Inbox(file, vi.fn()).list()).toEqual(inbox.list());
});

it('keeps in a notice only the comments that are still new, and reads it after the last', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, () => {});
  const a = { id: 'a', entry: { kind: 'sent' as const, id: 'R_1' } };
  const b = { id: 'b', entry: { kind: 'others' as const } };
  const receive = (sessionId: string, comments: Array<typeof a | typeof b>) =>
    inbox.receive({
      sessionId,
      title: 'acme/w #1: 2 new comments',
      body: '',
      review: { comments },
    });
  receive('s', [a, b]);
  const late = { id: 'late', entry: b.entry };
  await inbox.syncReviews(async (sessionIds) => {
    expect(sessionIds).toEqual(['s']);
    receive('s', [late]);
    return [{ sessionId: 's', ids: ['b', 'other'] }];
  });
  const restored = new Inbox(file, () => {});
  expect(restored.list()).toMatchObject([
    { read: false, source: { comments: [late] } },
    {
      read: false,
      title: 'acme/w #1: 1 new comment',
      body: 'In the Reviews tab.',
      source: { kind: 'review', sessionId: 's', comments: [b] },
    },
  ]);
  await restored.syncReviews(async () => [{ sessionId: 's', ids: [] }]);
  expect(restored.list()).toMatchObject([
    { read: true },
    { read: true, source: { comments: [b] } },
  ]);
});

describe('a notice about concerns', () => {
  const comment = { id: 'a', entry: { kind: 'sent' as const, id: 'R_1' } };
  const noticeOf = (comments: Array<typeof comment>, concerns: string[]) => {
    const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, 'notifications.json');
    new Inbox(file, () => {}).receive({
      sessionId: 's',
      title: 'acme/w #1: 2 concerns need you',
      body: 'Both limits are open.',
      review: { comments, concerns },
    });
    return new Inbox(file, () => {});
  };

  it('stays unread without a new comment, until none of its concerns needs the owner', async () => {
    const inbox = noticeOf([], ['T_1', 'T_2']);
    await inbox.syncReviews(async () => [{ sessionId: 's', ids: [], concerns: ['T_2', 'T_3'] }]);
    expect(inbox.list()).toMatchObject([
      {
        read: false,
        title: 'acme/w #1: 2 concerns need you',
        source: { concerns: ['T_2'], comments: [] },
      },
    ]);
    await inbox.syncReviews(async () => [{ sessionId: 's', ids: [], concerns: ['T_3'] }]);
    expect(inbox.list()).toMatchObject([{ read: true }]);
  });

  it('is read once the owner saw its comments', async () => {
    const inbox = noticeOf([comment], ['T_1']);
    await inbox.syncReviews(async () => [{ sessionId: 's', ids: ['a'], concerns: ['T_1'] }]);
    expect(inbox.list()).toMatchObject([{ read: false }]);
    await inbox.syncReviews(async () => [{ sessionId: 's', ids: [], concerns: ['T_1'] }]);
    expect(inbox.list()).toMatchObject([{ read: true }]);
  });
});

describe('a notice about a project', () => {
  const decision = (decisionId: string, revision = 1): ProjectAlertItem => ({
    kind: 'decision',
    decisionId,
    revision,
  });
  const change: ProjectAlertItem = { kind: 'planChange', changeId: 'c1' };
  const answer: ProjectAlertItem = { kind: 'answer', decisionId: '001', commentId: '7' };
  const about = (item: ProjectAlertItem, projectId = 'p1') => ({
    projectId,
    item,
    title: 'Export: decision 001 waits for you',
    body: 'Export two items',
  });
  const fileOf = () => {
    const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    return join(folder, 'notifications.json');
  };

  it('keeps what it opens after a restart', () => {
    const file = fileOf();
    const inbox = new Inbox(file, () => {});
    for (const item of [decision('001'), change, answer]) inbox.receive(about(item));
    expect(new Inbox(file, () => {}).list().map((n) => n.source)).toEqual([
      { kind: 'project', projectId: 'p1', item: answer },
      { kind: 'project', projectId: 'p1', item: change },
      { kind: 'project', projectId: 'p1', item: decision('001') },
    ]);
  });

  it('is skipped when the saved file does not say what it opens', () => {
    const file = fileOf();
    const inbox = new Inbox(file, () => {});
    inbox.receive(about(change));
    const [saved] = inbox.list();
    const damaged = [{ kind: 'planChange' }, { kind: 'decision', decisionId: '001' }, null].map(
      (item) => ({ ...saved, source: { ...saved!.source, item } }),
    );
    writeFileSync(file, JSON.stringify([...damaged, saved]));
    expect(new Inbox(file, () => {}).list()).toEqual([saved]);
  });

  it('is read once its item no longer waits, and the notices of what still waits stay unread', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    for (const item of [decision('001'), decision('001', 2), change, answer])
      inbox.receive(about(item));
    inbox.receive(about(decision('001'), 'p2'));
    const read = vi.fn(async (_projectIds: string[]) => [
      { projectId: 'p1', waiting: [decision('001', 2), answer] },
      { projectId: 'p2', waiting: [] },
    ]);
    await inbox.syncProjects(read);
    expect(read.mock.calls).toEqual([[['p2', 'p1']]]);
    expect(inbox.list().map((n) => n.read)).toEqual([true, false, true, false, true]);
  });

  it('stays unread when it arrives during the read', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    inbox.receive(about(change));
    await inbox.syncProjects(async () => {
      inbox.receive(about(decision('002')));
      return [{ projectId: 'p1', waiting: [] }];
    });
    expect(inbox.list().map((n) => n.read)).toEqual([false, true]);
  });

  it('recovers a review returned to the owner before reconnect without repeating a read notice', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    const item = decision('002');
    const read = async () => [{ projectId: 'p1', waiting: [item], returnedReviews: [about(item)] }];
    await inbox.syncProjects(read, true);
    expect(inbox.list()).toMatchObject([{ read: false, source: { projectId: 'p1', item } }]);
    inbox.mark([inbox.list()[0]!.id], true);
    await inbox.syncProjects(read, true);
    expect(inbox.list().map((n) => n.read)).toEqual([true]);
  });

  it('clears a recovered alert when the owner decided during the read of an empty inbox', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    const item = decision('002');
    const recovery = Promise.withResolvers<void>();
    const read = vi.fn(async ({ recoverReviews }: ParamsOf<'projects.waiting'>) => {
      if (!recoverReviews) return [{ projectId: 'p1', waiting: [] }];
      await recovery.promise;
      return [{ projectId: 'p1', waiting: [item], returnedReviews: [about(item)] }];
    });
    const sync = inbox.createProjectSync(read);
    sync(true);
    sync();
    sync();
    recovery.resolve();
    await expect.poll(() => inbox.list()).toMatchObject([{ read: true }]);
    expect(read.mock.calls).toEqual([
      [{ projectIds: [], recoverReviews: true }],
      [{ projectIds: ['p1'], recoverReviews: false }],
    ]);
  });

  it('keeps a reconnect request when another project change follows it during a failed read', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    inbox.receive(about(change));
    const pending = Promise.withResolvers<void>();
    const item = decision('002');
    const read = vi.fn(async ({ recoverReviews }: ParamsOf<'projects.waiting'>) => {
      if (!recoverReviews) await pending.promise;
      return [{ projectId: 'p1', waiting: [item], returnedReviews: [about(item)] }];
    });
    const sync = inbox.createProjectSync(read);
    sync();
    sync(true);
    sync();
    expect(read).toHaveBeenCalledTimes(1);
    pending.reject(new Error('Disconnected'));
    await expect.poll(() => inbox.list()).toMatchObject([{ read: false }, { read: true }]);
    expect(read.mock.calls[1]).toEqual([{ projectIds: ['p1'], recoverReviews: true }]);
  });

  it.each(['during', 'after'])(
    'retries recovery with an empty inbox on a project change %s a failed read',
    async (when) => {
      const inbox = new Inbox(fileOf(), () => {});
      const item = decision('002');
      const read = vi
        .fn(async ({ recoverReviews }: ParamsOf<'projects.waiting'>) =>
          recoverReviews
            ? [{ projectId: 'p1', waiting: [item], returnedReviews: [about(item)] }]
            : [],
        )
        .mockRejectedValueOnce(new Error('Disconnected'));
      const sync = inbox.createProjectSync(read);
      sync(true);
      if (when === 'after') {
        await new Promise((resolve) => setTimeout(resolve));
        expect(read).toHaveBeenCalledTimes(1);
      }
      sync();
      await expect.poll(() => inbox.list()).toMatchObject([{ read: false, source: { item } }]);
      expect(read).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenLastCalledWith({ projectIds: [], recoverReviews: true });
    },
  );

  it('asks the daemon nothing while no notice of a project is unread', async () => {
    const inbox = new Inbox(fileOf(), () => {});
    inbox.receive(alert);
    inbox.mark([inbox.receive(about(change))], true);
    const read = vi.fn(async () => []);
    await inbox.syncProjects(read);
    expect(read).not.toHaveBeenCalled();
  });
});

it('keeps the tab that a session notice opens', () => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const alert = { sessionId: 's', title: 'Review again', body: '', tab: 'changes' as const };
  new Inbox(file, () => {}).receive(alert);
  expect(new Inbox(file, () => {}).list()).toMatchObject([
    { source: { kind: 'session', sessionId: 's', tab: 'changes' } },
  ]);
});

describe('a notice that waits for the owner', () => {
  const inboxWith = (...alerts: Array<Parameters<Inbox['receive']>[0]>) => {
    const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const inbox = new Inbox(join(folder, 'notifications.json'), () => {});
    for (const each of alerts) inbox.receive(each);
    return inbox;
  };
  const question = { sessionId: 's', title: 'Search needs you', body: 'Which branch?' };
  const review = { sessionId: 's', title: 'Review again', body: '', tab: 'changes' as const };

  it('is read once its session no longer needs the owner, also when it is gone', async () => {
    const prompt = true as const;
    const inbox = inboxWith(
      { ...question, prompt },
      { ...question, sessionId: 'asks', prompt },
      { ...question, sessionId: 'gone', prompt },
      review,
    );
    await inbox.syncPrompts(async () => {
      inbox.receive({ ...question, body: 'During the read?', prompt });
      return [
        { id: 's', state: 'working' },
        { id: 'asks', state: 'needs_you' },
      ];
    });
    expect(inbox.list()).toMatchObject([
      { source: { sessionId: 's' }, read: false },
      { source: { sessionId: 's' }, read: false },
      { source: { sessionId: 'gone' }, read: true },
      { source: { sessionId: 'asks' }, read: false },
      { source: { sessionId: 's' }, read: true },
    ]);
  });

  it('reads no sessions while no prompt is unread', async () => {
    const read = vi.fn();
    await inboxWith(review).syncPrompts(read);
    expect(read).not.toHaveBeenCalled();
  });

  it('is read also when an older version saved it without the prompt flag', async () => {
    const inbox = inboxWith(
      question,
      { ...question, sessionId: 'asks' },
      { ...question, tab: 'reviews' },
      { ...question, title: 'Search' },
    );
    await inbox.syncPrompts(async () => [
      { id: 's', state: 'waiting' },
      { id: 'asks', state: 'needs_you' },
    ]);
    expect(inbox.list()).toMatchObject([
      { title: 'Search', read: false },
      { source: { tab: 'reviews' }, read: false },
      { source: { sessionId: 'asks' }, read: false },
      { source: { sessionId: 's' }, read: true },
    ]);
  });

  it('is read once the pull request needs something else, or nothing', async () => {
    const advice = { ...question, tab: 'reviews' as const, advice: 'approve' as const };
    const inbox = inboxWith(advice);
    const sync = (now?: 'approve' | null) =>
      inbox.syncReviews(async () => [
        { sessionId: 's', ids: [], ...(now === undefined ? {} : { advice: now }) },
      ]);
    await sync('approve');
    await sync();
    expect(inbox.list()).toMatchObject([{ read: false }]);
    await sync(null);
    expect(inbox.list()).toMatchObject([{ read: true }]);
  });
});
