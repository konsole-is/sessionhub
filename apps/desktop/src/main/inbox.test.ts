import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { Inbox } from './inbox.ts';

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
  await inbox.syncGit('s', async () => [{ key: alert.key, waiting: [] }]);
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
  inbox.receive({ ...alert, entry: question, entries: [question, other] });
  expect(inbox.list().filter((n) => !n.read)).toHaveLength(1);
  await inbox.syncGit('s', async () => [
    { key: alert.key, waiting: [{ ...other, author: null, at: 1 }] },
  ]);
  expect(inbox.list()[0]).toMatchObject({ read: false, source: { entry: other } });
  await inbox.syncGit('s', async () => [{ key: alert.key, waiting: [] }]);
  expect(inbox.list().every((n) => n.read)).toBe(true);
});

it('keeps ordinary feedback unread until the host can identify what waits', async ({
  onTestFinished,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const inbox = new Inbox(join(folder, 'notifications.json'), vi.fn());
  inbox.receive(alert);
  await inbox.syncGit('s', async () => [{ key: alert.key, waiting: [], offline: true }]);
  expect(inbox.list()[0]?.read).toBe(false);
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
