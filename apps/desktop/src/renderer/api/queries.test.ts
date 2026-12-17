import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { invalidateTopic, keys } from './queries.ts';

describe('invalidateTopic', () => {
  it('marks the review of the session stale on a changes notice', () => {
    const client = new QueryClient();
    client.setQueryData(keys.review('s1'), {});
    client.setQueryData(keys.review('s2'), {});
    invalidateTopic(client, 'changes', 's1');
    expect(client.getQueryState(keys.review('s1'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.review('s2'))?.isInvalidated).toBe(false);
  });

  it('marks every review stale on a changes notice without a session', () => {
    const client = new QueryClient();
    client.setQueryData(keys.review('s1'), {});
    invalidateTopic(client, 'changes', null);
    expect(client.getQueryState(keys.review('s1'))?.isInvalidated).toBe(true);
  });
});
