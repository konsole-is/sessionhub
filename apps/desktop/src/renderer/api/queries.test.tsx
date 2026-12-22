import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { RpcError, type Project, type ProjectView } from '@sessionhub/protocol';
import { installBridge } from '../test/bridge.ts';
import { invalidateTopic, keys, useProject, useProjects } from './queries.ts';

describe('invalidateTopic', () => {
  it('keeps global settings and unrelated sessions fresh on a scoped activity notice', () => {
    const client = new QueryClient();
    const global = [keys.config, keys.install, keys.repositories, keys.overview('other')];
    for (const key of [keys.sessions, keys.restart, ...global]) client.setQueryData(key, {});
    invalidateTopic(client, 'sessions', 'agent');
    expect(client.getQueryState(keys.sessions)?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.restart)?.isInvalidated).toBe(true);
    for (const key of global) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    invalidateTopic(client, 'sessions');
    for (const key of global) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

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

describe('project queries', () => {
  const project: Project = {
    id: 'p1',
    name: 'Export',
    summary: '',
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  };
  const view: ProjectView = { project, steps: [], sessionIds: [], repositories: [], pending: [] };

  const wrapper = (client: QueryClient) =>
    function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };

  it('marks the project list and each project stale on a projects notice', () => {
    const client = new QueryClient();
    client.setQueryData(keys.projects, []);
    client.setQueryData(keys.project('p1'), view);
    invalidateTopic(client, 'projects', null);
    expect(client.getQueryState(keys.projects)?.isInvalidated).toBe(true);
    expect(client.getQueryState(keys.project('p1'))?.isInvalidated).toBe(true);
  });

  it('lists the projects, and none from a daemon without projects', async () => {
    installBridge({ 'projects.list': () => [project] });
    const listed = renderHook(() => useProjects(), { wrapper: wrapper(new QueryClient()) });
    expect(listed.result.current).toEqual([]);
    await waitFor(() => expect(listed.result.current).toEqual([project]));

    installBridge({
      'projects.list': () => {
        throw new RpcError('unknown method projects.list', 'unknown_method');
      },
    });
    const older = renderHook(() => useProjects(), { wrapper: wrapper(new QueryClient()) });
    await waitFor(() => expect(older.result.current).toEqual([]));
  });

  it('reads one project', async () => {
    const { request } = installBridge({ 'projects.get': () => view });
    const { result } = renderHook(() => useProject('p1'), { wrapper: wrapper(new QueryClient()) });
    await waitFor(() => expect(result.current.data).toEqual(view));
    expect(request).toHaveBeenCalledWith('projects.get', { projectId: 'p1' });
  });
});
