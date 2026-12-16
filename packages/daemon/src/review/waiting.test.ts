import { describe, expect, it } from 'vitest';
import type { PullRequestDetail } from '@sessionhub/protocol';
import { issueNode, prNode } from '../../test/github-answers.ts';
import { toIssueSnapshot, type IssueNode } from '../hosts/github/issues.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import { entryIds, mergeStatus, waitingEntries, type ReadMarks } from './waiting.ts';

const pr = (patch: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  ...toSnapshot(prNode() as PullRequestNode, 1).detail,
  ...patch,
});
const issue = () => toIssueSnapshot(issueNode() as IssueNode).detail;
const off = { autoFix: false };
const ids = (entries: Array<{ kind: string; id: string }>) =>
  entries.map((entry) => `${entry.kind}:${entry.id}`);

describe('waitingEntries', () => {
  it("lists other people's comments, review texts, threads and a conflict, oldest first", () => {
    expect(ids(waitingEntries(pr(), 'alice', new Map(), off))).toEqual([
      'comment:IC_2',
      'review:R_2',
      'thread:C1',
      'conflict:conflict',
    ]);
  });

  it('lets a review thread of a bot wait, but not a plain comment of a bot', () => {
    const entries = waitingEntries(pr(), 'alice', new Map(), off);
    expect(entries.find((entry) => entry.kind === 'thread')!.author).toEqual({
      login: 'copilot-pull-request-reviewer',
      bot: true,
    });
    expect(ids(entries)).not.toContain('comment:IC_1');
  });

  it("does not let the owner's own comments wait, whatever the case of the login", () => {
    expect(ids(waitingEntries(pr(), 'BOB', new Map(), off))).not.toContain('comment:IC_2');
  });

  it("does not let a resolved thread wait, nor one whose last comment is the owner's", () => {
    const detail = pr();
    const [thread] = detail.threads;
    const resolved = { ...detail, threads: [{ ...thread!, resolved: true }] };
    expect(ids(waitingEntries(resolved, 'alice', new Map(), off))).not.toContain('thread:C1');
    const answered = {
      ...detail,
      threads: [
        {
          ...thread!,
          comments: [
            ...thread!.comments,
            { ...thread!.comments[0]!, id: 'C2', author: { login: 'alice', bot: false } },
          ],
        },
      ],
    };
    expect(ids(waitingEntries(answered, 'alice', new Map(), off))).not.toContain('thread:C2');
  });

  it('stops a comment from waiting once read, and lets it wait again when its author edits it later', () => {
    const editedAt = Date.parse('2026-12-13T12:05:00Z');
    const before: ReadMarks = new Map([['IC_2', editedAt - 1]]);
    const after: ReadMarks = new Map([['IC_2', editedAt]]);
    expect(ids(waitingEntries(pr(), 'alice', after, off))).not.toContain('comment:IC_2');
    expect(ids(waitingEntries(pr(), 'alice', before, off))).toContain('comment:IC_2');
  });

  it('lets a thread wait again when a new comment comes after the read one', () => {
    const marks: ReadMarks = new Map([['C1', Date.now()]]);
    expect(ids(waitingEntries(pr(), 'alice', marks, off))).not.toContain('thread:C1');
  });

  it('lets a conflict wait only on an open pull request, and only while auto-fix is off', () => {
    expect(ids(waitingEntries(pr(), 'alice', new Map(), { autoFix: true }))).not.toContain(
      'conflict:conflict',
    );
    expect(ids(waitingEntries(pr({ state: 'merged' }), 'alice', new Map(), off))).not.toContain(
      'conflict:conflict',
    );
  });

  it('lets a reopened thread wait, also with the owner last, until the owner reads it or replies after the reopen', () => {
    const detail = pr();
    const [thread] = detail.threads;
    const own = {
      ...detail,
      threads: [
        {
          ...thread!,
          comments: [
            ...thread!.comments,
            { ...thread!.comments[0]!, id: 'C2', author: { login: 'alice', bot: false } },
          ],
        },
      ],
    };
    const at = thread!.comments[0]!.createdAt + 100;
    const reopened = new Map([['T1', at]]);
    expect(ids(waitingEntries(own, 'alice', new Map(), { autoFix: false, reopened }))).toContain(
      'thread:C2',
    );
    expect(
      ids(waitingEntries(own, 'alice', new Map([['C2', at - 50]]), { autoFix: false, reopened })),
    ).toContain('thread:C2');
    expect(
      ids(waitingEntries(own, 'alice', new Map([['C2', at + 50]]), { autoFix: false, reopened })),
    ).not.toContain('thread:C2');
    const replied = {
      ...own,
      threads: [
        {
          ...own.threads[0]!,
          comments: [
            ...own.threads[0]!.comments,
            {
              ...thread!.comments[0]!,
              id: 'C3',
              author: { login: 'alice', bot: false },
              createdAt: at + 100,
            },
          ],
        },
      ],
    };
    expect(
      ids(waitingEntries(replied, 'alice', new Map(), { autoFix: false, reopened })),
    ).not.toContain('thread:C3');
  });

  it('lists the comments of an issue', () => {
    expect(ids(waitingEntries(issue(), 'bob', new Map(), off))).toEqual(['comment:IC_9']);
  });
});

describe('entryIds', () => {
  it('names every comment, review and last thread comment that can wait', () => {
    expect(entryIds(pr())).toEqual(['IC_1', 'IC_2', 'R_2', 'C1']);
    expect(entryIds(issue())).toEqual(['IC_9']);
  });

  it('gives no entry that waits after the first read marks them all read', () => {
    const marks: ReadMarks = new Map(entryIds(pr()).map((id) => [id, Date.now()]));
    expect(ids(waitingEntries(pr(), 'alice', marks, off))).toEqual(['conflict:conflict']);
  });
});

describe('mergeStatus', () => {
  const clean = pr({
    mergeable: 'clean',
    reviewDecision: 'approved',
    approvals: 2,
    requiredApprovals: 2,
    checks: [{ name: 'test', state: 'passed', url: null }],
  });

  it('shows the first blocker in the order conflicts, changes, failed check, approvals, running checks', () => {
    const failed = { name: 'test', state: 'failed' as const, url: null };
    const running = { name: 'lint', state: 'running' as const, url: null };
    expect(
      mergeStatus({ ...clean, mergeable: 'conflicting', reviewDecision: 'changes_requested' }).kind,
    ).toBe('conflicts');
    expect(
      mergeStatus({ ...clean, reviewDecision: 'changes_requested', checks: [failed] }).kind,
    ).toBe('changes_requested');
    expect(mergeStatus({ ...clean, checks: [failed, running], approvals: 0 })).toEqual({
      kind: 'failed_check',
      text: 'test failed',
    });
    expect(mergeStatus({ ...clean, approvals: 1, checks: [running] })).toEqual({
      kind: 'needs_approval',
      text: 'Needs 1 approval',
    });
    expect(mergeStatus({ ...clean, checks: [running, running] })).toEqual({
      kind: 'checks_running',
      text: '2 checks run',
    });
    expect(mergeStatus(clean)).toEqual({ kind: 'ready', text: 'Ready to merge' });
  });

  it('never says ready while the host requires a review, also when it does not say how many', () => {
    expect(
      mergeStatus({ ...clean, reviewDecision: 'review_required', requiredApprovals: null }),
    ).toEqual({ kind: 'needs_approval', text: 'Needs 1 approval' });
  });

  it('names a merged, closed or draft pull request first', () => {
    expect(mergeStatus({ ...clean, state: 'merged' }).text).toBe('Merged');
    expect(mergeStatus({ ...clean, state: 'closed' }).text).toBe('Closed');
    expect(mergeStatus({ ...clean, state: 'draft', mergeable: 'conflicting' }).text).toBe('Draft');
  });
});
