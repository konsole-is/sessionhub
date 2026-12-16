import { describe, expect, it } from 'vitest';
import type { IssueDetail } from '@sessionhub/protocol';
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
  step,
  waitingCount,
} from './git.ts';

const closedIssue = (stateReason: IssueDetail['stateReason']) =>
  issueItem(7, { issue: issueDetail({ state: 'closed', stateReason }) });

describe('filterItems', () => {
  const items = [prItem(5, { waiting: [waitingComment()] }), issueItem(7), prItem(9)];

  it('shows what waits, the pull requests or the issues', () => {
    expect(filterItems(items, 'all').map((item) => item.number)).toEqual([5, 7, 9]);
    expect(filterItems(items, 'waiting').map((item) => item.number)).toEqual([5]);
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
  it('shows Conflicts only while the pull request has conflicts, and Pull requests for an issue', () => {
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
});
