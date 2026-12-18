import { describe, expect, it } from 'vitest';
import type { RepositoryRow } from '@sessionhub/protocol';
import { FakeCodeHost } from '../../test/fake-code-host.ts';
import type { HostPullRequestRow } from '../hosts/code-host.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { localClones, withClones, type Clone } from './candidates.ts';

const repository = (path: string): RepositoryRow => ({
  name: path.split('/').at(-1)!,
  path,
  found: true,
});

const pr = (slug: string, number: number): HostPullRequestRow => ({
  slug,
  number,
  url: `https://github.com/${slug}/pull/${number}`,
  title: `Change ${number}`,
  author: 'ada',
  headRefName: `feat/${number}`,
  baseRefName: 'main',
  state: 'open',
  reviewRequested: true,
});

const clone = (slug: string, path: string): Clone => ({
  host: 'github',
  slug,
  name: path.split('/').at(-1)!,
  path,
});

const origins: Record<string, string | null> = {
  '/code/widgets': 'git@github.com:acme/widgets.git',
  '/code/widgets-copy': 'https://github.com/acme/widgets.git',
  '/code/gadgets': 'https://github.com/Acme/Gadgets',
  '/code/internal': 'git@gitlab.example.com:acme/internal.git',
  '/code/scratch': null,
};
const originOf = async (path: string) => origins[path] ?? null;
const hosts = new HostRegistry([new FakeCodeHost()]);

describe('localClones', () => {
  it('lists the repositories whose origin is on a code host, in the order given', async () => {
    const rows = ['scratch', 'widgets', 'internal', 'gadgets'].map((name) =>
      repository(`/code/${name}`),
    );
    expect(await localClones(hosts, rows, originOf)).toEqual([
      clone('acme/widgets', '/code/widgets'),
      clone('acme/gadgets', '/code/gadgets'),
    ]);
  });

  it('lists a repository with two clones once, at the first path', async () => {
    const rows = [repository('/code/widgets-copy'), repository('/code/widgets')];
    expect(await localClones(hosts, rows, originOf)).toEqual([
      clone('acme/widgets', '/code/widgets-copy'),
    ]);
  });

  it('reads at most 16 origins at a time', async () => {
    let active = 0;
    let most = 0;
    const slowOrigin = async () => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      return null;
    };
    const many = Array.from({ length: 40 }, (_, index) => repository(`/code/r${index}`));
    await localClones(hosts, many, slowOrigin);
    expect(most).toBe(16);
  });
});

describe('withClones', () => {
  it('gives the path of the clone, with no read of the host when each row has one', async () => {
    const host = new FakeCodeHost();
    const rows = await withClones(
      host,
      [pr('acme/widgets', 1)],
      [clone('acme/widgets', '/code/widgets')],
    );
    expect(rows).toEqual([{ ...pr('acme/widgets', 1), repoPath: '/code/widgets' }]);
    expect(host.nameReads).toEqual([]);
  });

  it('gives null for a repository without a clone', async () => {
    const rows = await withClones(
      new FakeCodeHost(),
      [pr('other/thing', 9)],
      [clone('acme/widgets', '/code/widgets')],
    );
    expect(rows).toEqual([{ ...pr('other/thing', 9), repoPath: null }]);
  });

  it('finds the clone of a repository that the host renamed', async () => {
    const host = new FakeCodeHost();
    host.renamed.set('acme/old-widgets', 'acme/widgets');
    const rows = await withClones(
      host,
      [pr('acme/widgets', 1)],
      [clone('acme/old-widgets', '/code/old-widgets')],
    );
    expect(rows[0]!.repoPath).toBe('/code/old-widgets');
  });

  it('prefers the clone that already has the current name', async () => {
    const host = new FakeCodeHost();
    host.renamed.set('acme/old-widgets', 'acme/widgets');
    const rows = await withClones(
      host,
      [pr('acme/widgets', 1), pr('other/thing', 2)],
      [clone('acme/old-widgets', '/code/old-widgets'), clone('acme/widgets', '/code/widgets')],
    );
    expect(rows.map((row) => row.repoPath)).toEqual(['/code/widgets', null]);
  });

  it('asks the host nothing without a clone on it', async () => {
    const host = new FakeCodeHost();
    await withClones(host, [pr('other/thing', 9)], []);
    expect(host.nameReads).toEqual([]);
  });
});
