import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { projectDecision } from '../../test/fixtures.ts';
import { reviewTag, useOpenedRevisions } from './openedRevisions.ts';

beforeEach(() => localStorage.clear());

describe('reviewTag', () => {
  it.each([
    ['pending', 1, undefined, 'New'],
    ['pending', 1, 1, 'To review'],
    ['pending', 2, 1, 'New'],
    ['accepted', 1, undefined, null],
    ['rejected', 1, undefined, null],
  ] as const)('%s, revision %s, opened %s: %s', (status, revision, opened, tag) => {
    expect(reviewTag({ status, revision }, opened)).toBe(tag);
  });
});

describe('useOpenedRevisions', () => {
  const first = projectDecision({ id: '001', revision: 2 });
  const second = projectDecision({ id: '002' });

  it('keeps the latest revision when the owner opens an earlier one', () => {
    const { result } = renderHook(() => useOpenedRevisions('p1'));
    act(() => result.current.markOpened('001', 2, [first]));
    act(() => result.current.markOpened('001', 1, [first]));
    expect(result.current.openedRevisions).toEqual({ '001': 2 });
  });

  it('forgets a decision that no longer waits', () => {
    const { result } = renderHook(() => useOpenedRevisions('p1'));
    act(() => result.current.markOpened('001', 2, [first, second]));
    act(() => result.current.markOpened('002', 1, [{ ...first, status: 'accepted' }, second]));
    expect(result.current.openedRevisions).toEqual({ '002': 1 });
  });

  it('keeps the projects apart and survives a broken entry', () => {
    localStorage.setItem('sessionhub.openedDecisions', 'not json');
    const one = renderHook(() => useOpenedRevisions('p1'));
    act(() => one.result.current.markOpened('001', 2, [first]));
    expect(renderHook(() => useOpenedRevisions('p2')).result.current.openedRevisions).toEqual({});
    expect(renderHook(() => useOpenedRevisions('p1')).result.current.openedRevisions).toEqual({
      '001': 2,
    });
  });
});
