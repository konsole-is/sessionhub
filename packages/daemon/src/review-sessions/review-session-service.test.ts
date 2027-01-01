import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manyGitCommands } from '../../../../test/timeouts.ts';
import { slashed } from '../../../../test/platform.ts';
import { reviewStartPrompt, type RpcClient } from '@sessionhub/protocol';
import { connectToDaemon, type Paths } from '@sessionhub/protocol/node';
import { oneLine, testDaemonPaths } from '../../test/helpers.ts';
import { FakeCodeHost } from '../../test/fake-code-host.ts';
import { Daemon, type DaemonOptions } from '../daemon.ts';
import { HostUnavailableError } from '../hosts/code-host.ts';
import { readMainCheckout } from '../worktrees/main-checkout-watch.ts';
import { HostRegistry } from '../hosts/registry.ts';
import { gitTestEnv, testRepoWithPullRequest } from '../worktrees/test-repo.ts';
import { fakeClaude, waitFor, waitForAgentArgs } from '../../test/review-daemon.ts';

describe('review sessions', manyGitCommands, () => {
  let repo: ReturnType<typeof testRepoWithPullRequest>;
  let daemon: Daemon;
  let client: RpcClient;
  let host: FakeCodeHost;
  let paths: Paths;
  let home: string;

  const startDaemon = async (options: Partial<DaemonOptions> = {}) => {
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
      pollHosts: false,
      hosts: new HostRegistry([host]),
      ...options,
    });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
  };

  beforeEach(async () => {
    repo = testRepoWithPullRequest();
    // The origin is on GitHub for the daemon, and git fetches it from the bare repository.
    repo.git(repo.dir, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
    const gitConfig = join(repo.home, 'gitconfig');
    writeFileSync(
      gitConfig,
      `[url "${slashed(repo.origin)}"]\n\tinsteadOf = https://github.com/acme/widgets.git\n`,
    );
    vi.stubEnv('GIT_CONFIG_GLOBAL', gitConfig);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    home = join(repo.home, 'home');
    mkdirSync(home);
    paths = testDaemonPaths(home);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(
      paths.config,
      JSON.stringify({
        agents: { fake: { command: fakeClaude(home), resume: null } },
        defaultAgent: 'fake',
        hosts: { github: { enabled: false } },
        roots: [repo.home],
        scanDepth: 1,
        // A review session starts in a worktree whatever this says.
        worktrees: { startSessionsInWorktree: false },
      }),
    );
    host = new FakeCodeHost();
    host.reviewable.set('acme/widgets#1', {
      url: 'https://github.com/acme/widgets/pull/1',
      title: 'Faster export',
      author: 'mona',
      baseRefName: 'main',
      baseRefOid: repo.baseTip,
      headRefName: 'faster-export',
      headRefOid: repo.head,
      state: 'open',
      viewerIsAuthor: false,
      reviewRequested: false,
    });
    await startDaemon();
  });

  afterEach(async () => {
    client.close();
    await daemon.stop();
    vi.unstubAllEnvs();
    // An agent or git process of the session can still write in the folder for a moment after
    // the daemon stops, and macOS then fails the delete with ENOTEMPTY.
    rmSync(repo.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(paths.runtimeDir, { recursive: true, force: true });
  });

  const start = () => client.request('reviews.start', { repo: repo.dir, number: 1 });
  const worktreeGit = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, env: gitTestEnv, encoding: 'utf8' }).trim();

  it('starts a review session in a worktree at the head of the pull request', async () => {
    const session = await start();
    expect(session.title).toBe('#1 Faster export');
    expect(session.review).toEqual({
      slug: 'acme/widgets',
      number: 1,
      title: 'Faster export',
      author: 'mona',
    });
    expect(session.cwd).not.toBe(repo.dir);
    expect(worktreeGit(session.cwd, 'rev-parse', 'HEAD')).toBe(repo.head);
    const listed = await client.request('sessions.list', {});
    expect(listed.find((each) => each.id === session.id)!.review).toMatchObject({ number: 1 });
  });

  it('keeps the daemon from stopping as idle while the pull request is read', async () => {
    const read = Promise.withResolvers<void>();
    const readPullRequest = host.pullRequestForReview.bind(host);
    vi.spyOn(host, 'pullRequestForReview').mockImplementationOnce(async (...params) => {
      await read.promise;
      return readPullRequest(...params);
    });
    const review = start();
    review.catch(() => {});
    expect(await client.request('daemon.stopIfIdle', {})).toBe(false);
    read.resolve();
    expect((await review).title).toBe('#1 Faster export');
  });

  it('shows the changes of a pull request that a merge commit put on the base branch', async () => {
    const url = 'https://github.com/acme/widgets/pull/1';
    const other = join(repo.home, 'other');
    repo.git(other, 'fetch', '-q', 'origin', 'refs/pull/1/head');
    repo.git(other, 'merge', '-q', '--no-ff', '-m', 'merge', 'FETCH_HEAD');
    repo.git(other, 'push', '-q', 'origin', 'main');
    host.reviewable.set('acme/widgets#1', {
      ...host.reviewable.get('acme/widgets#1')!,
      state: 'merged',
    });
    const link = await client.request('reviews.resolveLink', { url });
    const session = await client.request('reviews.start', { repo: link!.repoPath!, number: 1 });
    const view = await client.request('reviews.get', { sessionId: session.id });
    expect(view.base).toBe(repo.mergeBase);
    expect(view.workspace.diff.map((file) => file.path)).toContain('changed.txt');
  });

  it.each(['merged', 'closed'] as const)(
    'starts a review of a %s pull request whose base branch is gone',
    async (state) => {
      host.reviewable.set('acme/widgets#1', {
        ...host.reviewable.get('acme/widgets#1')!,
        baseRefName: 'deleted',
        state,
      });
      const view = await client.request('reviews.get', { sessionId: (await start()).id });
      expect(view.head).toBe(repo.head);
      expect(view.base).toBe(repo.mergeBase);
    },
  );

  it('gives the start prompt to the agent', async () => {
    const session = await start();
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() =>
      daemon.host.buffer(terminal!.id).includes('[sessionhub review · acme/widgets #1]'),
    );
  });

  it("adds the owner's instructions of the configuration as it is at the start", async () => {
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: {
        ...config,
        reviews: { ...config.reviews, startInstructions: 'Name the risks first.' },
      },
    });
    const session = await start();
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    await waitFor(() =>
      oneLine(daemon.host.buffer(terminal!.id)).includes('Name the risks first.'),
    );
  });

  it('gives the same session to a second start, and to two starts at once', async () => {
    const [first, second] = await Promise.all([start(), start()]);
    expect(second.id).toBe(first.id);
    expect((await start()).id).toBe(first.id);
    const reviews = (await client.request('sessions.list', {})).filter((each) => each.review);
    expect(reviews).toHaveLength(1);
    expect(host.reviewReads).toHaveLength(1);
  });

  it('refuses a folder that is not a main checkout of the repository list with not_cloned', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'sessionhub-elsewhere-'));
    try {
      execFileSync('git', ['init', '-q', elsewhere], { env: gitTestEnv });
      await expect(
        client.request('reviews.start', { repo: elsewhere, number: 1 }),
      ).rejects.toMatchObject({ code: 'not_cloned' });
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
    await expect(
      client.request('reviews.start', { repo: join(repo.home, 'nowhere'), number: 1 }),
    ).rejects.toMatchObject({ code: 'not_cloned' });
    const linked = join(repo.home, 'linked');
    repo.git(repo.dir, 'worktree', 'add', '-q', linked);
    await expect(
      client.request('reviews.start', { repo: linked, number: 1 }),
    ).rejects.toMatchObject({ code: 'not_cloned' });
  });

  it('refuses a pull request that the host does not have with not_found', async () => {
    await expect(
      client.request('reviews.start', { repo: repo.dir, number: 2 }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('gives the diff of the pinned commits, also after edits and commits in the worktree', async () => {
    const session = await start();
    const before = await client.request('reviews.get', { sessionId: session.id });
    expect(before.head).toBe(repo.head);
    expect(before.base).toBe(repo.mergeBase);
    expect(before.workspace.root).toBe(session.cwd);
    expect(before.workspace.diff.map((file) => file.path).sort()).toEqual([
      'added.txt',
      'changed.txt',
      'gone.txt',
      'image.bin',
      'new-name.txt',
    ]);
    writeFileSync(join(session.cwd, 'added.txt'), 'and committed this\n');
    worktreeGit(session.cwd, 'commit', '-q', '-m', 'agent', 'added.txt');
    worktreeGit(session.cwd, 'checkout', '-q', '--detach', repo.mergeBase);
    writeFileSync(join(session.cwd, 'changed.txt'), 'edited after the checkout\n');
    const after = await client.request('reviews.get', { sessionId: session.id });
    expect(after.workspace.diff).toEqual(before.workspace.diff);
    expect(after.head).toBe(repo.head);
  });

  it('groups the files of an explanation, and lists the rest under Not explained', async () => {
    const session = await start();
    daemon.store.replaceExplanations(session.id, session.cwd, [
      {
        title: 'Rename and change',
        summary: 'Moves a file and changes a line.',
        files: [{ path: 'new-name.txt' }, { path: 'changed.txt', note: 'The main change' }],
      },
    ]);
    const view = await client.request('reviews.get', { sessionId: session.id });
    const groups = view.workspace.changes.map((change) => ({
      title: change.title,
      files: change.files.map((file) => file.path).sort(),
    }));
    expect(groups).toEqual([
      { title: 'Not explained', files: ['added.txt', 'gone.txt', 'image.bin'] },
      { title: 'Rename and change', files: ['changed.txt', 'new-name.txt'] },
    ]);
  });

  it('reads a file at the pinned head, and a deleted file at the pinned merge base', async () => {
    const session = await start();
    writeFileSync(join(session.cwd, 'changed.txt'), 'the agent edited this\n');
    const read = (path: string, side?: 'head' | 'base') =>
      client.request('reviews.readFile', {
        sessionId: session.id,
        path,
        ...(side ? { side } : {}),
      });
    expect(await read('changed.txt')).toEqual({ content: 'one\nTWO\nthree\n' });
    expect(await read('changed.txt', 'base')).toEqual({ content: 'one\ntwo\nthree\n' });
    expect(await read('gone.txt')).toEqual({ content: null });
    expect(await read('gone.txt', 'base')).toEqual({ content: 'deleted by the pull request\n' });
  });

  it('reads a file at the pin that the view expects, and refuses another commit with outdated', async () => {
    const session = await start();
    const read = (path: string, side: 'head' | 'base', at?: string) =>
      client.request('reviews.readFile', {
        sessionId: session.id,
        path,
        side,
        ...(at ? { at } : {}),
      });
    expect(await read('changed.txt', 'head', repo.head)).toEqual({ content: 'one\nTWO\nthree\n' });
    expect(await read('changed.txt', 'base', repo.mergeBase)).toEqual({
      content: 'one\ntwo\nthree\n',
    });
    await expect(read('changed.txt', 'head', repo.mergeBase)).rejects.toMatchObject({
      code: 'outdated',
    });
    await expect(read('changed.txt', 'base', repo.head)).rejects.toMatchObject({
      code: 'outdated',
    });
    expect(await read('changed.txt', 'head')).toEqual({ content: 'one\nTWO\nthree\n' });
  });

  const pins = () =>
    repo.git(repo.dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/sessionhub/');

  it('answers a host that cannot be read with unavailable, and keeps its message', async () => {
    host.reviewFail = new HostUnavailableError('gh is not logged in');
    await expect(start()).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('gh is not logged in'),
    });
  });

  it('leaves no pinned commit when the review cannot be stored', async () => {
    vi.spyOn(daemon.store, 'insertReview').mockImplementation(() => {
      throw new Error('the disk is full');
    });
    await expect(start()).rejects.toThrow('the disk is full');
    expect(pins()).toBe('');
  });

  it('pins nothing for a review session that was archived while it started', async () => {
    client.close();
    await daemon.stop();
    // The first look at the main checkout holds the start for a while.
    await startDaemon({
      readMainCheckout: async (main) => {
        await new Promise((resolve) => setTimeout(resolve, 3000));
        return readMainCheckout(main);
      },
    });
    const started = start();
    await waitFor(() => daemon.store.listSessions().length > 0);
    const [session] = daemon.store.listSessions();
    await client.request('sessions.archive', { sessionId: session!.id, running: 'archive' });
    await started;
    expect(pins()).toBe('');
    expect(daemon.store.getSession(session!.id)!.state).toBe('archived');
  });

  it('makes an archive wait for the start hook of the session', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let sessionId: string | null = null;
    let hookDone = false;
    const created = daemon.sessions.create({ cwd: repo.dir }, 'owner', {
      alwaysWorktree: true,
      beforeLaunch: async (record) => {
        sessionId = record.id;
        await gate;
        hookDone = true;
      },
    });
    await waitFor(() => sessionId !== null);
    const archived = daemon.sessions.archive(sessionId!, 'archive').then(() => hookDone);
    setTimeout(release, 500);
    expect(await archived).toBe(true);
    await created;
  });

  it('folds a file whose header says that a tool generated it, also a large one', async () => {
    writeFileSync(
      join(repo.fork, 'generated.ts'),
      `// Code generated by a tool. DO NOT EDIT.\n${'export const x = 1;\n'.repeat(5000)}`,
    );
    repo.git(repo.fork, 'add', '.');
    repo.git(repo.fork, 'commit', '-q', '-m', 'generated');
    repo.git(repo.fork, 'push', '-q', '-f', 'origin', 'HEAD:refs/pull/1/head');
    const session = await start();
    const view = await client.request('reviews.get', { sessionId: session.id });
    const file = view.workspace.changes
      .flatMap((change) => change.files)
      .find((each) => each.path === 'generated.ts');
    expect(file).toMatchObject({ role: 'generated' });
    const added = view.workspace.changes
      .flatMap((change) => change.files)
      .find((each) => each.path === 'added.txt');
    expect(added).toMatchObject({ role: 'core' });
  });

  it('starts in a main checkout whose git folder is elsewhere', async () => {
    client.close();
    await daemon.stop();
    repo.git(repo.dir, 'init', '-q', '--separate-git-dir', join(repo.home, 'separate.git'));
    await startDaemon();
    const session = await start();
    expect(session.review).toMatchObject({ slug: 'acme/widgets', number: 1 });
    expect(worktreeGit(session.cwd, 'rev-parse', 'HEAD')).toBe(repo.head);
  });

  it('starts Claude Code without the settings and MCP servers of the repository', async () => {
    const claude = slashed(join(home, 'claude'));
    // No Claude configuration exists: the server comes from the sessionhub command.
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'no-claude-config'));
    client.close();
    await daemon.stop();
    await startDaemon({ cliCommand: { command: '/bin/sessionhub', args: ['--dev'] } });
    const server = { type: 'stdio', command: '/bin/sessionhub', args: ['--dev', 'mcp'] };
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: {
        ...config,
        agents: { ...config.agents, claude: { command: claude, resume: null } },
        defaultAgent: 'claude',
      },
    });
    const session = await start();
    const [terminal] = await client.request('terminals.list', { sessionId: session.id });
    const args = await waitForAgentArgs(() => daemon.host.buffer(terminal!.id));
    const at = args.indexOf('--setting-sources');
    expect(at).toBeGreaterThanOrEqual(0);
    // The agent has no prompt template, so the prompt comes last. A flag ends the values of
    // --mcp-config before it.
    expect(args.slice(at)).toEqual([
      '--setting-sources',
      'user',
      '--mcp-config',
      JSON.stringify({ mcpServers: { sessionhub: server } }),
      '--strict-mcp-config',
      reviewStartPrompt(
        {
          slug: 'acme/widgets',
          number: 1,
          title: 'Faster export',
          author: 'mona',
          url: 'https://github.com/acme/widgets/pull/1',
          baseRefName: 'main',
          headRefName: 'faster-export',
          state: 'open',
          isOwn: false,
        },
        '',
      ),
    ]);
  });

  it('launches one agent, for untrusted code, when a reopen comes while the session starts', async () => {
    const claude = slashed(join(home, 'claude'));
    client.close();
    await daemon.stop();
    // The first look at the main checkout holds the start for a while.
    await startDaemon({
      readMainCheckout: async (main) => {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        return readMainCheckout(main);
      },
    });
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: {
        ...config,
        agents: { ...config.agents, claude: { command: claude, resume: null } },
        defaultAgent: 'claude',
      },
    });
    const started = start();
    await waitFor(() => daemon.store.listSessions().length > 0);
    const [session] = daemon.store.listSessions();
    await client.request('sessions.reopen', { sessionId: session!.id });
    await started;
    const agents = (await client.request('terminals.list', { sessionId: session!.id })).filter(
      (terminal) => terminal.kind === 'agent',
    );
    expect(agents).toHaveLength(1);
    const output = () => daemon.host.buffer(agents[0]!.id);
    const args = await waitForAgentArgs(output);
    expect(
      output()
        .split('\n')
        .filter((line) => line.startsWith('args: ')),
    ).toHaveLength(1);
    expect(args).toContain('--strict-mcp-config');
  });

  it.each([
    ['a path', '.', ''],
    ['a quoted path with a space', 'my tools', '"'],
  ])(
    'launches each session in a review worktree for untrusted code, from %s',
    async (_, folder, quote) => {
      mkdirSync(join(home, folder), { recursive: true });
      if (folder !== '.') copyFileSync(join(home, 'claude'), join(home, folder, 'claude'));
      const claude = quote + slashed(join(home, folder, 'claude')) + quote;
      const config = await client.request('config.get', {});
      await client.request('config.set', {
        config: {
          ...config,
          agents: {
            ...config.agents,
            claude: { command: claude, resume: `${claude} --resume {id}` },
          },
        },
      });
      /** The arguments of the newest agent launch of the session. */
      const lastArgs = async (sessionId: string) => {
        const agents = (await client.request('terminals.list', { sessionId })).filter(
          (terminal) => terminal.kind === 'agent',
        );
        const terminal = agents.at(-1)!;
        return waitForAgentArgs(() => daemon.host.buffer(terminal.id));
      };
      const review = await start();
      mkdirSync(join(review.cwd, 'sub'));
      for (const cwd of [review.cwd, join(review.cwd, 'sub')]) {
        const session = await client.request('sessions.create', { cwd, agent: 'claude' });
        expect(await lastArgs(session.id)).toContain('--strict-mcp-config');
        await client.request('sessions.stop', { sessionId: session.id });
        daemon.store.updateSession(session.id, { agentSessionId: `agent-${session.id}` });
        await client.request('sessions.reopen', { sessionId: session.id });
        const resumed = await lastArgs(session.id);
        expect(resumed.slice(0, 2)).toEqual(['--resume', `agent-${session.id}`]);
        expect(resumed).toContain('--strict-mcp-config');
      }
      const elsewhere = await client.request('sessions.create', { cwd: repo.dir, agent: 'claude' });
      expect(await lastArgs(elsewhere.id)).not.toContain('--strict-mcp-config');
    },
  );

  it.each([
    'export CODEX_HOME=/tmp/profile && codex resume {id}',
    'claude --resume {id} --settings .claude/settings.json',
  ])('refuses unsafe resume command %s in an untrusted review', async (resume) => {
    const review = await start();
    await client.request('sessions.stop', { sessionId: review.id });
    daemon.store.updateSession(review.id, { agentSessionId: 'native' });
    const config = await client.request('config.get', {});
    await client.request('config.set', {
      config: {
        ...config,
        agents: {
          fake: {
            command: 'claude',
            resume,
          },
        },
      },
    });
    await expect(client.request('sessions.reopen', { sessionId: review.id })).rejects.toThrow(
      /untrusted/,
    );
  });

  it('refuses get and readFile for a session that is no review session', async () => {
    const plain = await client.request('sessions.create', { cwd: repo.dir });
    await expect(client.request('reviews.get', { sessionId: plain.id })).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      client.request('reviews.readFile', { sessionId: plain.id, path: 'changed.txt' }),
    ).rejects.toMatchObject({ code: 'invalid' });
  });

  it('pins the commits while the session lives, and deletes the pins when it is archived', async () => {
    const session = await start();
    const pins = () =>
      repo.git(repo.dir, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/sessionhub/');
    expect(pins().split('\n').sort()).toEqual([
      `refs/sessionhub/reviews/${session.id}/base ${repo.mergeBase}`,
      `refs/sessionhub/reviews/${session.id}/head ${repo.head}`,
    ]);
    await client.request('sessions.archive', { sessionId: session.id, running: 'archive' });
    expect(pins()).toBe('');
    expect(readFileSync(join(repo.dir, 'changed.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
  });
});

describe('reviews.candidates', () => {
  let home: string;
  let daemon: Daemon | null = null;
  let client: RpcClient | null = null;
  let paths: Paths | null = null;

  async function start(hosts: HostRegistry): Promise<RpcClient> {
    paths = testDaemonPaths(home);
    mkdirSync(paths.configDir, { recursive: true });
    writeFileSync(paths.config, JSON.stringify({ roots: [join(home, 'code')] }));
    daemon = new Daemon({
      paths,
      env: { PATH: process.env.PATH, HOME: home },
      pollHosts: false,
      hosts,
    });
    await daemon.start();
    client = await connectToDaemon(paths, 2000);
    return client;
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'sessionhub-reviews-'));
  });

  afterEach(async () => {
    client?.close();
    await daemon?.stop();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (paths) rmSync(paths.runtimeDir, { recursive: true, force: true });
  });

  const row = (slug: string, number: number, reviewRequested: boolean) => ({
    slug,
    number,
    url: `https://github.com/${slug}/pull/${number}`,
    title: 'Export widgets',
    author: 'ada',
    headRefName: 'feat/export',
    baseRefName: 'main',
    state: 'open' as const,
    reviewRequested,
  });

  /** A repository in the folder that the daemon scans, and its real path. */
  const clone = (name: string, origin: string) => {
    const repo = join(home, 'code', name);
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', origin]);
    return realpathSync(repo);
  };

  it('lists the local repositories and reads nothing from the host', async () => {
    const path = clone('widgets', 'git@github.com:acme/widgets.git');
    clone('internal', 'git@gitlab.example.com:acme/internal.git');
    const host = new FakeCodeHost();
    const rpc = await start(new HostRegistry([host]));
    await expect(rpc.request('reviews.repositories', {})).resolves.toEqual([
      { slug: 'acme/widgets', name: 'widgets', path },
    ]);
    expect([host.openReads, host.nameReads, host.reads]).toEqual([[], [], []]);
  });

  it('lists the open pull requests of one repository, and reads only that one', async () => {
    const path = clone('widgets', 'git@github.com:acme/widgets.git');
    clone('gadgets', 'git@github.com:acme/gadgets.git');
    const host = new FakeCodeHost();
    host.open.set('acme/widgets', [row('acme/widgets', 3, false)]);
    const rpc = await start(new HostRegistry([host]));
    await expect(rpc.request('reviews.openPullRequests', { repo: path })).resolves.toEqual([
      { ...row('acme/widgets', 3, false), repoPath: path },
    ]);
    expect(host.openReads).toEqual([['acme/widgets']]);
  });

  it('fails the list of open pull requests when the read fails, or when the host gives no data', async () => {
    const path = clone('widgets', 'git@github.com:acme/widgets.git');
    const host = new FakeCodeHost();
    const rpc = await start(new HostRegistry([host]));
    host.openFail = new Error('gh is not logged in');
    await expect(rpc.request('reviews.openPullRequests', { repo: path })).rejects.toMatchObject({
      code: 'unavailable',
      message: 'could not read GitHub: gh is not logged in',
    });
    host.openPullRequests = async () => new Map();
    await expect(rpc.request('reviews.openPullRequests', { repo: path })).rejects.toMatchObject({
      code: 'unavailable',
      message: expect.stringContaining('GitHub gives no data for acme/widgets'),
    });
    await expect(
      rpc.request('reviews.openPullRequests', { repo: join(home, 'nowhere') }),
    ).rejects.toMatchObject({ code: 'not_cloned' });
  });

  it('lists the pull requests that ask the owner for a review, with their clones', async () => {
    const path = clone('widgets', 'git@github.com:acme/widgets.git');
    const host = new FakeCodeHost();
    host.requested = [row('acme/widgets', 3, true), row('other/thing', 5, true)];
    const rpc = await start(new HostRegistry([host]));
    const pullRequests = [
      { ...row('acme/widgets', 3, true), repoPath: path },
      { ...row('other/thing', 5, true), repoPath: null },
    ];
    await expect(rpc.request('reviews.requested', {})).resolves.toEqual({
      pullRequests,
      incomplete: null,
    });
    host.requestedIncomplete = 'one organization needs a sign-in';
    await expect(rpc.request('reviews.requested', {})).resolves.toEqual({
      pullRequests,
      incomplete: 'one organization needs a sign-in',
    });
    host.requestedFail = new Error('search failed');
    await expect(rpc.request('reviews.requested', {})).rejects.toMatchObject({
      code: 'unavailable',
      message: 'could not read GitHub: search failed',
    });
  });

  describe('a link', () => {
    const found = {
      url: 'https://github.com/acme/widgets/pull/7',
      title: 'Export widgets',
      author: 'ada',
      headRefName: 'feat/export',
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      headRefOid: 'a'.repeat(40),
      state: 'merged' as const,
      viewerIsAuthor: false,
      reviewRequested: true,
    };

    it('gives the pull request with the path of its clone', async () => {
      const path = clone('widgets', 'git@github.com:acme/widgets.git');
      const host = new FakeCodeHost();
      host.reviewable.set('acme/widgets#7', found);
      const rpc = await start(new HostRegistry([host]));
      await expect(
        rpc.request('reviews.resolveLink', {
          url: ' https://github.com/Acme/Widgets/pull/7/files#diff-1 \n',
        }),
      ).resolves.toEqual({
        ...row('acme/widgets', 7, true),
        state: 'merged',
        repoPath: path,
      });
    });

    it('finds the clone when the link or the origin has the old name of a repository', async () => {
      const path = clone('widgets', 'git@github.com:acme/old-widgets.git');
      const host = new FakeCodeHost();
      host.renamed.set('acme/old-widgets', 'acme/widgets');
      host.reviewable.set('acme/widgets#7', found);
      host.reviewable.set('acme/older-widgets#7', found);
      const rpc = await start(new HostRegistry([host]));
      for (const name of ['widgets', 'older-widgets'])
        await expect(
          rpc.request('reviews.resolveLink', { url: `https://github.com/acme/${name}/pull/7` }),
        ).resolves.toMatchObject({ slug: 'acme/widgets', repoPath: path });
    });

    it('marks a pull request written by the owner as isOwn', async () => {
      const path = clone('widgets', 'git@github.com:acme/widgets.git');
      const host = new FakeCodeHost();
      host.reviewable.set('acme/widgets#7', { ...found, author: 'owner', viewerIsAuthor: true });
      const rpc = await start(new HostRegistry([host]));
      await expect(
        rpc.request('reviews.resolveLink', { url: 'https://github.com/acme/widgets/pull/7' }),
      ).resolves.toMatchObject({ slug: 'acme/widgets', isOwn: true, repoPath: path });
    });

    it('gives null for a pull request that the host does not have', async () => {
      const rpc = await start(new HostRegistry([new FakeCodeHost()]));
      await expect(
        rpc.request('reviews.resolveLink', { url: 'https://github.com/acme/widgets/pull/8' }),
      ).resolves.toBeNull();
    });

    it('refuses a text that is no link to a pull request, and fails when the read fails', async () => {
      const host = new FakeCodeHost();
      const rpc = await start(new HostRegistry([host]));
      for (const url of ['https://github.com/acme/widgets/issues/7', 'https://example.com', ''])
        await expect(rpc.request('reviews.resolveLink', { url })).rejects.toMatchObject({
          code: 'invalid',
        });
      host.reviewFail = new Error('offline');
      await expect(rpc.request('reviews.resolveLink', { url: found.url })).rejects.toMatchObject({
        code: 'unavailable',
      });
    });
  });
});
