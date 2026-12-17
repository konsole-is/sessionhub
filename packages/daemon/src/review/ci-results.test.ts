import { describe, expect, it } from 'vitest';
import type { HostCheck, PullRequestDetail } from '@sessionhub/protocol';
import { prNode } from '../../test/github-answers.ts';
import { toSnapshot, type PullRequestNode } from '../hosts/github/pull-requests.ts';
import { checksRun, ciResultOf } from './ci-results.ts';

const check = (name: string, state: HostCheck['state']): HostCheck => ({
  name,
  state,
  url: `https://ci.example.com/${name}`,
  logId: null,
});

const done = [check('lint', 'failed'), check('test', 'passed'), check('build', 'passed')];

/** A read of a pull request whose head is `c9`, with `checks` read on `checksCommit`. */
const read = (checks: HostCheck[], patch: Partial<PullRequestDetail> = {}): PullRequestDetail => ({
  ...toSnapshot(prNode() as PullRequestNode, 1).detail,
  headRefOid: 'c9',
  checksCommit: 'c9',
  checks,
  ...patch,
});

describe('ciResultOf', () => {
  it('finds no result when the checks were read on another commit than the head', () => {
    expect(ciResultOf(read(done), read(done, { checksCommit: 'c8' }))).toBeNull();
  });

  it('finds no result when the read does not name the commit of its checks', () => {
    expect(ciResultOf(read(done), read(done, { checksCommit: undefined }))).toBeNull();
  });

  it('finds no result when the host has more checks than the read holds', () => {
    const cut = read(done, { checksTruncated: true });
    expect(ciResultOf(cut, cut)).toBeNull();
  });

  it('says that checks run when a read that the host cut holds a running check', () => {
    expect(checksRun(read([...done, check('e2e', 'running')], { checksTruncated: true }))).toBe(
      true,
    );
  });

  it('finds no result for a pull request without checks', () => {
    expect(ciResultOf(read([]), read([]))).toBeNull();
  });

  it('finds no result while a check runs', () => {
    const running = [...done, check('e2e', 'running')];
    expect(ciResultOf(read(running), read(running))).toBeNull();
  });

  it('finds no result on the first read', () => {
    expect(ciResultOf(null, read(done))).toBeNull();
  });

  it('finds no result when the read before was on another commit', () => {
    expect(ciResultOf(read(done, { checksCommit: 'c8', headRefOid: 'c8' }), read(done))).toBeNull();
  });

  it('finds no result when the read before had another set of checks', () => {
    expect(ciResultOf(read(done.slice(0, 2)), read(done))).toBeNull();
  });

  it('finds no result when a check ran in the read before', () => {
    const before = [check('lint', 'running'), ...done.slice(1)];
    expect(ciResultOf(read(before), read(done))).toBeNull();
  });

  it('finds a failure with the failed checks when two reads agree', () => {
    expect(ciResultOf(read([...done].reverse()), read(done))).toEqual({
      commit: 'c9',
      outcome: 'failed',
      total: 3,
      failed: [check('lint', 'failed')],
    });
  });

  it('finds a pass when two reads agree and no check failed', () => {
    const passed = Array.from({ length: 7 }, (_, index) => check(`c${index}`, 'passed'));
    expect(ciResultOf(read(passed), read(passed))).toEqual({
      commit: 'c9',
      outcome: 'passed',
      total: 7,
      failed: [],
    });
  });

  it('gives the outcome of the current read when a rerun changed a check between the reads', () => {
    const rerun = [check('lint', 'passed'), ...done.slice(1)];
    expect(ciResultOf(read(done), read(rerun))).toMatchObject({ outcome: 'passed', failed: [] });
  });
});

describe('checksRun', () => {
  it('is true while a check on the head commit runs', () => {
    expect(checksRun(read([...done, check('e2e', 'running')]))).toBe(true);
  });

  it('is false when every check on the head commit is done', () => {
    expect(checksRun(read(done))).toBe(false);
  });

  it('is false when the running checks belong to an older commit', () => {
    expect(checksRun(read([check('e2e', 'running')], { checksCommit: 'c8' }))).toBe(false);
  });
});
