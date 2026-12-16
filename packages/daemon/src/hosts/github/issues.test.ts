import { describe, expect, it } from 'vitest';
import { issueNode } from '../../../test/github-answers.ts';
import { toIssueSnapshot, type IssueNode } from './issues.ts';

describe('toIssueSnapshot', () => {
  it('reads the title, state, author, labels, description and comments', () => {
    const snapshot = toIssueSnapshot(issueNode() as IssueNode);
    expect(snapshot).toMatchObject({
      kind: 'issue',
      title: 'Export widgets',
      detail: {
        state: 'open',
        author: { login: 'dave', bot: false },
        labels: ['feature', 'export'],
        body: 'Users want a file of their widgets.',
        updatedAt: Date.parse('2026-12-12T09:00:00Z'),
        commentCount: 1,
      },
    });
    expect(snapshot.detail.comments[0]).toMatchObject({
      id: 'IC_9',
      body: 'CSV is enough for now.',
    });
  });

  it('lists the pull requests that close it first, then the newest mention, each once', () => {
    expect(
      toIssueSnapshot(issueNode() as IssueNode).detail.pullRequests.map((link) => [
        link.number,
        link.title,
        link.closes,
      ]),
    ).toEqual([
      [5, 'Add widget export', true],
      [6, 'Spike: export as JSON', false],
    ]);
  });

  it('reads a closed issue as closed', () => {
    const node = { ...issueNode(), state: 'CLOSED' as const };
    expect(toIssueSnapshot(node as IssueNode).detail.state).toBe('closed');
  });

  it('reads why an issue closed: completed, or not planned for a duplicate too', () => {
    const reason = (stateReason: string | null) =>
      toIssueSnapshot({ ...issueNode(), state: 'CLOSED', stateReason } as IssueNode).detail
        .stateReason;
    expect(reason('COMPLETED')).toBe('completed');
    expect(reason('NOT_PLANNED')).toBe('not_planned');
    expect(reason('DUPLICATE')).toBe('not_planned');
    expect(reason('REOPENED')).toBeNull();
    expect(reason(null)).toBeNull();
  });
});
