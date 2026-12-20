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

it('skips damaged rows without losing the other destinations', ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), 'inbox-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'notifications.json');
  const inbox = new Inbox(file, vi.fn());
  inbox.receive(alert);
  writeFileSync(file, JSON.stringify([null, ...inbox.list(), { source: {} }]));
  expect(new Inbox(file, vi.fn()).list()).toEqual(inbox.list());
});
