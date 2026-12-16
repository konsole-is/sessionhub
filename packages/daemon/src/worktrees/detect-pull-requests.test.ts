import { describe, expect, it } from 'vitest';
import type { PullRequestCandidate } from '../hosts/code-host.ts';
import { pickPullRequest } from './detect-pull-requests.ts';

function candidate(patch: Partial<PullRequestCandidate>): PullRequestCandidate {
  return {
    url: 'https://github.com/acme/widgets/pull/1',
    number: 1,
    state: 'merged',
    headRefOid: 'a1',
    headOwner: 'acme',
    ...patch,
  };
}

describe('pickPullRequest', () => {
  const inHistory = (commits: string[]) => async (commit: string) => commits.includes(commit);

  it('takes an open pull request over a newer merged one', async () => {
    const merged = candidate({ number: 3, state: 'merged', headRefOid: 'c3' });
    const open = candidate({ number: 2, state: 'open', headRefOid: 'c2' });
    expect(await pickPullRequest([merged, open], 'acme', inHistory(['c2', 'c3']))).toBe(open);
  });

  it('takes the newest when none is open', async () => {
    const newer = candidate({ number: 5, state: 'closed', headRefOid: 'c5' });
    const older = candidate({ number: 4, state: 'merged', headRefOid: 'c4' });
    expect(await pickPullRequest([newer, older], 'acme', inHistory(['c4', 'c5']))).toBe(newer);
  });

  it('skips a pull request whose head commit is not in the branch history', async () => {
    const reused = candidate({ number: 9, state: 'merged', headRefOid: 'other' });
    expect(await pickPullRequest([reused], 'acme', inHistory(['mine']))).toBeNull();
  });

  it('skips a pull request from a fork of another owner', async () => {
    const fork = candidate({ headOwner: 'someone-else', headRefOid: 'c1' });
    expect(await pickPullRequest([fork], 'acme', inHistory(['c1']))).toBeNull();
    expect(await pickPullRequest([fork], null, inHistory(['c1']))).toBe(fork);
  });
});
