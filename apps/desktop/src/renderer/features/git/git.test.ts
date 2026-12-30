import { describe, expect, it } from 'vitest';
import type { HostItem, IssueDetail, SessionState } from '@sessionhub/protocol';
import {
  issueDetail,
  issueItem,
  prItem,
  pullRequestDetail,
  waitingComment,
} from '../../test/git.ts';
import {
  actionRows,
  banner,
  filterItems,
  hostProblem,
  itemState,
  itemTabs,
  phaseGroups,
  sessionGroups,
  signalingItems,
  sourceSession,
  step,
  waitingCount,
} from './git.ts';

const closedIssue = (stateReason: IssueDetail['stateReason']) =>
  issueItem(7, { issue: issueDetail({ state: 'closed', stateReason }) });

describe('filterItems', () => {
  const items = [
    prItem(5, { waiting: [waitingComment()] }),
    issueItem(7),
    prItem(9, { autoFixed: [{ id: 'C1', threadId: 'T1', at: 1 }] }),
  ];

  it('shows what waits, what was Auto-fixed, the pull requests or the issues', () => {
    expect(filterItems(items, 'all').map((item) => item.number)).toEqual([5, 7, 9]);
    expect(filterItems(items, 'waiting').map((item) => item.number)).toEqual([5]);
    expect(filterItems(items, 'autoFixed').map((item) => item.number)).toEqual([9]);
    expect(filterItems(items, 'pr').map((item) => item.number)).toEqual([5, 9]);
    expect(filterItems(items, 'issue').map((item) => item.number)).toEqual([7]);
  });

  it('counts the entries that wait on all items', () => {
    expect(
      waitingCount([
        prItem(5, { waiting: [waitingComment('a'), waitingComment('b')] }),
        issueItem(7),
      ]),
    ).toBe(2);
  });
});

describe('signalingItems', () => {
  const own = prItem(5, { ownerSessionId: 's1', sessionIds: ['s1'] });
  const ofChild = prItem(6, { ownerSessionId: 'c1', sessionIds: ['c1'] });
  const numbers = (state: SessionState) =>
    signalingItems([own, ofChild], 's1', [
      { id: 's1', state: 'idle' },
      { id: 'c1', state },
    ]).map((item) => item.number);

  it.each(['working', 'waiting', 'needs_you', 'idle'] as const)(
    'leaves out the items of a child that is %s',
    (state) => expect(numbers(state)).toEqual([5]),
  );

  it('keeps the items of a child that ended', () => {
    expect(numbers('ended')).toEqual([5, 6]);
  });

  it('keeps the items of a child that the app does not know', () => {
    expect(signalingItems([ofChild], 's1', [])).toEqual([ofChild]);
  });

  it('leaves out an item that both the session and its live child list, when the child owns it', () => {
    const shared = prItem(7, { ownerSessionId: 'c1', sessionIds: ['s1', 'c1'] });
    expect(signalingItems([shared], 's1', [{ id: 'c1', state: 'idle' }])).toEqual([]);
  });
});

describe('sourceSession', () => {
  it('is the owner session when the tree of the tab holds it', () => {
    expect(sourceSession(prItem(5, { ownerSessionId: 'c1', sessionIds: ['s1', 'c1'] }), 's1')).toBe(
      'c1',
    );
  });

  it('is the session of the tab for an item that it lists and a session outside the tree owns', () => {
    expect(
      sourceSession(prItem(5, { ownerSessionId: 'far', sessionIds: ['c1', 's1'] }), 's1'),
    ).toBe('s1');
  });

  it('is the first session of the tree that lists the item when the tab session does not', () => {
    expect(
      sourceSession(prItem(5, { ownerSessionId: 'far', sessionIds: ['c2', 'c1'] }), 's1'),
    ).toBe('c2');
  });
});

describe('sessionGroups', () => {
  const from = (number: number, id: string) =>
    prItem(number, { ownerSessionId: id, sessionIds: [id] });
  const titles = new Map([
    ['s1', 'Add retries'],
    ['c1', 'Write the notes'],
  ]);
  const shape = (items: ReturnType<typeof from>[]) =>
    sessionGroups(items, 's1', titles).map((group) => [
      group.sessionId,
      group.title,
      group.items.map((item) => item.number),
    ]);

  it('puts the session of the tab first and the others in the order of their first item', () => {
    expect(
      shape([from(9, 'c2'), from(8, 'c1'), from(7, 's1'), from(6, 'c2'), from(5, 's1')]),
    ).toEqual([
      ['s1', 'This session', [7, 5]],
      ['c2', 'Another session', [9, 6]],
      ['c1', 'Write the notes', [8]],
    ]);
  });

  it('has no group for a session without items', () => {
    expect(shape([from(8, 'c1')])).toEqual([['c1', 'Write the notes', [8]]]);
    expect(shape([])).toEqual([]);
  });
});

describe('banner', () => {
  it('names a conflict with the base branch, a merged and a closed item', () => {
    expect(
      banner(prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) })),
    ).toEqual({
      tone: 'conflict',
      text: 'This branch has conflicts with main. It cannot merge until they are resolved.',
    });
    expect(banner(prItem(5, { pullRequest: pullRequestDetail({ state: 'merged' }) }))?.tone).toBe(
      'merged',
    );
    expect(banner(closedIssue('completed'))).toEqual({
      tone: 'merged',
      text: 'This issue is closed as completed.',
    });
    expect(banner(closedIssue('not_planned'))).toEqual({
      tone: 'not_planned',
      text: 'This issue is closed as not planned.',
    });
    expect(banner(prItem(5))).toBeNull();
  });
});

describe('itemState', () => {
  it('reads a closed issue as completed unless it closed as not planned', () => {
    expect(itemState(closedIssue('completed'))).toBe('completed');
    expect(itemState(closedIssue(null))).toBe('completed');
    expect(itemState(closedIssue(undefined))).toBe('completed');
    expect(itemState(closedIssue('not_planned'))).toBe('not_planned');
    expect(itemState(issueItem(7))).toBe('open');
    expect(itemState(prItem(5, { pullRequest: pullRequestDetail({ state: 'closed' }) }))).toBe(
      'closed',
    );
  });
});

describe('itemTabs', () => {
  it('shows Conflicts for a conflicting pull request, and Pull requests for an issue', () => {
    expect(itemTabs(prItem(5))).toEqual(['summary', 'conversation', 'commits', 'checks']);
    expect(
      itemTabs(prItem(5, { pullRequest: pullRequestDetail({ mergeable: 'conflicting' }) })),
    ).toEqual(['summary', 'conversation', 'conflicts', 'commits', 'checks']);
    expect(itemTabs(issueItem(7))).toEqual(['summary', 'conversation', 'pulls']);
  });
});

describe('actionRows', () => {
  it('says what each row does, and which open the browser', () => {
    const rows = actionRows(
      prItem(5, {
        waiting: [waitingComment()],
        mergeStatus: { kind: 'needs_approval', text: 'Needs 1 approval' },
        pullRequest: pullRequestDetail({
          checks: [
            { name: 'test', state: 'failed', url: null },
            { name: 'lint', state: 'passed', url: null },
          ],
        }),
      }),
    );
    expect(rows.map((row) => [row.label, row.value, row.hint, row.action?.kind ?? null])).toEqual([
      ['Waits for you', '1 entry', 'Open them', 'tab'],
      ['Auto-fixed', 'Nothing', null, null],
      ['Merge', 'Needs 1 approval', 'Ask for a review on GitHub', 'browser'],
      ['Checks', '1 failed, 1 passed', 'See the checks', 'tab'],
    ]);
  });

  it('opens the remaining conflict discussion from Waits for you', () => {
    const [waiting] = actionRows(
      prItem(5, {
        waiting: [
          {
            kind: 'conflict',
            id: 'conflict',
            threadId: null,
            author: null,
            at: 1,
            discussion: true,
          },
        ],
      }),
    );
    expect(waiting?.action).toEqual({ kind: 'tab', tab: 'conflicts' });
  });

  it('keeps the Conflicts tab while a session owes an answer about conflicts that are gone', () => {
    const entry = {
      kind: 'conflict' as const,
      id: 'conflict',
      threadId: null,
      author: null,
      at: 1,
    };
    const tabs = (discussion: boolean) =>
      itemTabs(
        prItem(5, { withAgent: discussion ? [{ ...entry, discussion, agent: 'claude' }] : [] }),
      );
    expect(tabs(true)).toContain('conflicts');
    expect(tabs(false)).not.toContain('conflicts');
  });

  it('opens the Conflicts tab for a conflict fix that the owner did not review', () => {
    const fixed = prItem(5, { autoFixed: [{ id: 'conflict', threadId: null, at: 1 }] });
    expect(itemTabs(fixed)).toContain('conflicts');
    expect(actionRows(fixed).find((row) => row.id === 'autoFixed')?.action).toEqual({
      kind: 'tab',
      tab: 'conflicts',
    });
  });

  it('opens the conflicts from the merge row of a conflicting pull request', () => {
    const merge = actionRows(
      prItem(5, { mergeStatus: { kind: 'conflicts', text: 'Has conflicts' } }),
    ).find((row) => row.id === 'merge');
    expect(merge).toMatchObject({
      hint: 'See the conflicts',
      action: { kind: 'tab', tab: 'conflicts' },
    });
  });

  it('gives a row that does nothing no hint', () => {
    const [waiting] = actionRows(prItem(5));
    expect(waiting).toMatchObject({ value: 'Nothing', hint: null, action: null });
  });
});

describe('hostProblem', () => {
  it('gives the error of a host, then a rate limit, else nothing', () => {
    const host = {
      host: 'github',
      hostName: 'GitHub',
      error: null,
      rateLimitedUntil: null,
      readAt: 1,
    };
    expect(hostProblem([{ ...host, error: 'Run gh auth login.' }])).toBe('Run gh auth login.');
    expect(hostProblem([{ ...host, rateLimitedUntil: Date.now() + 60_000 }])).toMatch(
      /^GitHub limits requests until .*\. The list shows the last read\.$/,
    );
    expect(hostProblem([host])).toBeNull();
  });
});

describe('step', () => {
  it('moves by one within the list, and to the ends with Home and End', () => {
    expect(step('ArrowDown', 0, 3, 'ArrowUp', 'ArrowDown')).toBe(1);
    expect(step('ArrowDown', 2, 3, 'ArrowUp', 'ArrowDown')).toBe(2);
    expect(step('ArrowUp', 0, 3, 'ArrowUp', 'ArrowDown')).toBe(0);
    expect(step('End', 0, 3, 'ArrowUp', 'ArrowDown')).toBe(2);
    expect(step('x', 0, 3, 'ArrowUp', 'ArrowDown')).toBeNull();
    expect(step('ArrowDown', 0, 0, 'ArrowUp', 'ArrowDown')).toBeNull();
  });

  it('gives no step for a key with Shift, Alt, Ctrl or Meta', () => {
    const key = {
      key: 'ArrowDown',
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    };
    expect(step(key, 0, 3, 'ArrowUp', 'ArrowDown')).toBe(1);
    for (const modifier of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'])
      expect(step({ ...key, [modifier]: true }, 0, 3, 'ArrowUp', 'ArrowDown')).toBeNull();
  });
});

describe('phaseGroups', () => {
  const from = (number: number, id: string) =>
    prItem(number, { ownerSessionId: id, sessionIds: [id] });
  const phase = (title: string, urls: string[], sessionIds: string[] = []) => ({
    id: title,
    title,
    urls,
    sessionIds,
  });
  const shape = (items: HostItem[], phases: ReturnType<typeof phase>[]) =>
    phaseGroups(items, phases, '').map((group) => [
      group.title,
      group.items.map((item) => item.number),
    ]);

  it('orders the groups by the plan, not by the items', () => {
    const [late, early] = [from(9, 'a'), from(5, 'b')];
    expect(shape([late, early], [phase('Agree', [early.url]), phase('Build', [late.url])])).toEqual(
      [
        ['Agree', [5]],
        ['Build', [9]],
      ],
    );
  });

  it('puts an item under the first phase with a step that links to it', () => {
    const item = from(5, 'a');
    expect(
      shape([item], [phase('Agree', []), phase('Build', [item.url]), phase('Ship', [item.url])]),
    ).toEqual([['Build', [5]]]);
  });

  it('puts an item without a link under the first phase in which its session holds a step', () => {
    expect(shape([from(5, 'a')], [phase('Agree', [], ['b']), phase('Build', [], ['a'])])).toEqual([
      ['Build', [5]],
    ]);
  });

  it('prefers the link of a step over the session of the item', () => {
    const item = from(5, 'a');
    expect(shape([item], [phase('Agree', [], ['a']), phase('Build', [item.url])])).toEqual([
      ['Build', [5]],
    ]);
  });

  it('puts the items of no phase last, under "No phase"', () => {
    const linked = from(5, 'a');
    expect(shape([from(9, 'c'), linked], [phase('Agree', [linked.url])])).toEqual([
      ['Agree', [5]],
      ['No phase', [9]],
    ]);
  });

  it('has no group for a phase without items', () => {
    expect(shape([], [phase('Agree', [])])).toEqual([]);
  });

  it('puts the items of a phase under its steps, in the order of the plan', () => {
    const [second, first, loose] = [from(9, 'a'), from(5, 'a'), from(7, 'a')];
    const build = {
      ...phase('Build', [], ['a']),
      steps: [
        { id: 's3', title: 'Define the fields', position: 3, urls: [first.url] },
        { id: 's4', title: 'Write the guide', position: 4, urls: [] },
        { id: 's5', title: 'Reconcile', position: 5, urls: [second.url, first.url] },
      ],
    };
    const [group] = phaseGroups([second, first, loose], [build], '');
    expect(
      group!.steps.map((step) => [step.position, step.title, step.items.map((i) => i.number)]),
    ).toEqual([
      [3, 'Define the fields', [5]],
      [5, 'Reconcile', [9]],
    ]);
    expect(group!.rest.map((item) => item.number)).toEqual([7]);
  });

  it('puts an item under the phase of the step that links to it', () => {
    const item = from(5, 'a');
    const build = {
      ...phase('Build', []),
      steps: [{ id: 's1', title: 'Reconcile', position: 1, urls: [item.url] }],
    };
    expect(shape([item], [phase('Agree', [], ['a']), build])).toEqual([['Build', [5]]]);
  });

  it('numbers a phase by its place in the plan, also after a phase without items', () => {
    const item = from(5, 'a');
    const groups = phaseGroups(
      [item, from(9, 'c')],
      [phase('Agree', []), phase('Build', [item.url])],
      '',
    );
    expect(groups.map((group) => group.position)).toEqual([2, undefined]);
  });
});
