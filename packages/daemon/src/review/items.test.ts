import { describe, expect, it } from 'vitest';
import type { PullRequestDetail } from '@sessionhub/protocol';
import { githubLinks } from '../hosts/github/links.ts';
import type { HostItemRecord, TrackedItem } from '../store/store.ts';
import { isDue, itemMembers, type ItemMember } from './items.ts';

const MINUTE = 60_000;
const PR = 'https://github.com/acme/widgets/pull/5';
const ISSUE = 'https://github.com/acme/widgets/issues/7';

const tracked = (
  sessionId: string,
  url: string,
  createdAt: number,
  patch: Partial<TrackedItem> = {},
): TrackedItem => ({
  id: createdAt,
  sessionId,
  kind: url.includes('/pull/') ? 'pr' : 'issue',
  title: 'Item',
  url,
  createdAt,
  pr: null,
  ancestorIds: [],
  ended: false,
  ...patch,
});

function row(key: string, patch: Partial<HostItemRecord> = {}): HostItemRecord {
  return {
    key,
    kind: 'pr',
    title: '',
    detail: null,
    fetchedAt: null,
    error: null,
    missingAt: null,
    seenOpen: false,
    finalReads: 0,
    baselined: false,
    ...patch,
  };
}

const prDetail = (patch: Partial<PullRequestDetail> = {}) =>
  ({ state: 'open', checks: [], issues: [], ...patch }) as unknown as PullRequestDetail;

const link = (number: number, closes: boolean) => ({
  url: `https://github.com/acme/widgets/issues/${number}`,
  repo: 'acme/widgets',
  number,
  title: null,
  closes,
});

const members = (entries: TrackedItem[], rows: HostItemRecord[] = []) =>
  itemMembers(entries, new Map(rows.map((entry) => [entry.key, entry])), githubLinks.parseItemUrl);

describe('itemMembers', () => {
  it('gives an item to the session that added it last', () => {
    const { members: found } = members([tracked('a', PR, 1), tracked('b', PR, 2)]);
    const member = found.get('github:acme/widgets#5')!;
    expect(member.ownerSessionId).toBe('b');
    expect([...member.sessions.keys()]).toEqual(['a', 'b']);
    expect(member.artifacts).toHaveLength(2);
  });

  it.each([
    ['its parent', ['parent']],
    ['a session further up', ['between', 'parent']],
  ])('keeps an item with the child session that %s also added later', (_who, ancestorIds) => {
    const { members: found } = members([
      tracked('child', PR, 1, { ancestorIds }),
      tracked('parent', PR, 2),
    ]);
    expect(found.get('github:acme/widgets#5')).toMatchObject({
      ownerSessionId: 'child',
      addedAt: 1,
    });
  });

  it('gives an item to the child session that added it last when two children have it', () => {
    const child = { ancestorIds: ['parent'] };
    const { members: found } = members([
      tracked('a', PR, 1, child),
      tracked('b', PR, 2, child),
      tracked('parent', PR, 3),
    ]);
    expect(found.get('github:acme/widgets#5')!.ownerSessionId).toBe('b');
  });

  it('gives the item of an ended child session to its parent that also has it', () => {
    const { members: found } = members([
      tracked('parent', PR, 1),
      tracked('child', PR, 2, { ancestorIds: ['parent'], ended: true }),
    ]);
    expect(found.get('github:acme/widgets#5')!.ownerSessionId).toBe('parent');
  });

  it('leaves an item with an ended session when no other session has it', () => {
    const { members: found } = members([tracked('a', PR, 1, { ended: true })]);
    expect(found.get('github:acme/widgets#5')!.ownerSessionId).toBe('a');
  });

  it('adds the issues that a read pull request names, owned by the owner of the pull request', () => {
    const { members: found } = members(
      [tracked('a', PR, 1)],
      [
        row('github:acme/widgets#5', {
          detail: prDetail({ issues: [link(7, true), link(8, false)] }),
        }),
      ],
    );
    expect(found.get('github:acme/widgets#7')).toMatchObject({
      linkedOnly: true,
      ownerSessionId: 'a',
      ref: { kind: 'issue' },
    });
    expect(found.get('github:acme/widgets#8')!.ref.kind).toBeNull();
  });

  it('keeps an issue that a session added as its own, not as linked', () => {
    const { members: found } = members(
      [tracked('a', PR, 1), tracked('b', ISSUE, 2)],
      [row('github:acme/widgets#5', { detail: prDetail({ issues: [link(7, true)] }) })],
    );
    expect(found.get('github:acme/widgets#7')).toMatchObject({
      linkedOnly: false,
      ownerSessionId: 'b',
    });
  });

  it('drops a mention that a read found to be a pull request, and keeps its read', () => {
    const { members: found, keep } = members(
      [tracked('a', PR, 1)],
      [
        row('github:acme/widgets#5', { detail: prDetail({ issues: [link(8, false)] }) }),
        row('github:acme/widgets#8', { kind: 'pr' }),
      ],
    );
    expect(found.has('github:acme/widgets#8')).toBe(false);
    expect(keep.has('github:acme/widgets#8')).toBe(true);
  });

  it('skips a link of no known host', () => {
    expect(members([tracked('a', 'https://example.com/pull/5', 1)]).members.size).toBe(0);
  });
});

describe('isDue', () => {
  const intervals = { liveMinutes: 2, idleMinutes: 15 };
  const member = members([tracked('a', PR, 1)]).members.get('github:acme/widgets#5')!;
  const due = (
    record: HostItemRecord | undefined,
    now: number,
    live = false,
    of: ItemMember = member,
  ) => isDue(of, record, now, intervals, () => live);
  const key = 'github:acme/widgets#5';

  it('reads an item that was never read', () => {
    expect(due(undefined, 0)).toBe(true);
  });

  it('waits the idle interval after the host did not find the item', () => {
    expect(due(row(key, { missingAt: 0 }), 14 * MINUTE)).toBe(false);
    expect(due(row(key, { missingAt: 0 }), 15 * MINUTE)).toBe(true);
  });

  it('reads at the live interval while a session runs or a check runs, and at the idle interval otherwise', () => {
    const read = row(key, { fetchedAt: 0, detail: prDetail() });
    expect(due(read, 2 * MINUTE, true)).toBe(true);
    expect(due(read, 2 * MINUTE, false)).toBe(false);
    const running = row(key, {
      fetchedAt: 0,
      detail: prDetail({ checks: [{ name: 'test', state: 'running', url: null }] }),
    });
    expect(due(running, 2 * MINUTE, false)).toBe(true);
    expect(due(read, 15 * MINUTE, false)).toBe(true);
  });

  it('reads a merged item one more time after the read that found it merged, then no more', () => {
    const merged = (finalReads: number) =>
      row(key, { fetchedAt: 0, seenOpen: true, finalReads, detail: prDetail({ state: 'merged' }) });
    expect(due(merged(1), 60 * MINUTE)).toBe(true);
    expect(due(merged(2), 60 * MINUTE)).toBe(false);
  });

  it('does not read again an item that was closed at its first read', () => {
    const closed = row(key, { fetchedAt: 0, finalReads: 1, detail: prDetail({ state: 'closed' }) });
    expect(due(closed, 60 * MINUTE)).toBe(false);
  });
});
