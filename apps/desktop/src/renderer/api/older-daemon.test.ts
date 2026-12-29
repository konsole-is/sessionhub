import { describe, expect, it } from 'vitest';
import {
  defaultConfig,
  RpcError,
  type Config,
  type Project,
  type Thread,
} from '@sessionhub/protocol';
import { configFromOlderDaemon, fromOlderDaemon, projectsFromOlderDaemon } from './older-daemon.ts';

const base = {
  id: 1,
  sessionId: 's',
  root: '/r',
  path: 'a.go',
  fromLine: 1,
  toLine: 1,
  resolved: false,
  createdAt: 0,
};

const message = {
  id: 1,
  threadId: 1,
  authorName: 'octocat',
  body: 'Why?',
  at: 1,
  fromTranscript: false,
};

describe('fromOlderDaemon', () => {
  it('reads the GitHub names of a daemon from the release before', () => {
    const thread = fromOlderDaemon({
      ...base,
      github: { prUrl: 'https://github.com/acme/widgets/pull/2', threadId: 'T1', outdated: true },
      messages: [
        { ...message, author: 'github', postedToGithub: true },
        { ...message, id: 2, author: 'you', postedToGithub: false },
      ],
    });
    expect(thread.host).toEqual({
      host: 'github',
      hostName: 'GitHub',
      prUrl: 'https://github.com/acme/widgets/pull/2',
      threadId: 'T1',
      outdated: true,
    });
    expect(thread).not.toHaveProperty('github');
    expect(thread.fix).toBe(false);
    expect(thread.messages.map((m) => [m.author, m.postedToHost])).toEqual([
      ['host', true],
      ['you', false],
    ]);
    expect(thread.messages[0]).not.toHaveProperty('postedToGithub');
  });

  it('keeps a thread in the names of this release as it is', () => {
    const current: Thread = {
      ...base,
      fix: true,
      host: {
        host: 'github',
        hostName: 'GitHub',
        prUrl: 'https://github.com/acme/widgets/pull/2',
        threadId: 'T1',
        outdated: false,
      },
      messages: [{ ...message, author: 'host', postedToHost: true }],
    };
    expect(fromOlderDaemon(current)).toEqual(current);
  });

  it('gives an own comment thread no host', () => {
    const thread = fromOlderDaemon({
      ...base,
      github: null,
      messages: [{ ...message, author: 'you', postedToGithub: false }],
    });
    expect(thread.host).toBeNull();
  });
});

describe('configFromOlderDaemon', () => {
  it('gives the configuration of a daemon without Review alerts their defaults', () => {
    const { reviews: _reviews, ...older } = defaultConfig();
    expect(configFromOlderDaemon(older)).toEqual(defaultConfig());
  });

  it('gives Review alerts without notification settings their defaults', () => {
    const { notifications: _notifications, ...reviews } = defaultConfig().reviews;
    expect(configFromOlderDaemon({ ...defaultConfig(), reviews })).toEqual(defaultConfig());
  });

  it('gives a configuration without agent instructions or an auto-fix rule their defaults', () => {
    const { agentInstructions: _instructions, ...config } = defaultConfig();
    const { autoFixRule: _rule, ...reviews } = config.reviews;
    expect(configFromOlderDaemon({ ...config, reviews })).toEqual(defaultConfig());
  });

  it('gives Review alerts without a list of bots whose comments wait an empty list', () => {
    const { waitingBots: _bots, ...reviews } = defaultConfig().reviews;
    expect(configFromOlderDaemon({ ...defaultConfig(), reviews })).toEqual(defaultConfig());
  });

  it('gives Review alerts without instructions for after a review their default', () => {
    const { follow: _follow, ...reviews } = defaultConfig().reviews;
    expect(configFromOlderDaemon({ ...defaultConfig(), reviews })).toEqual(defaultConfig());
  });

  it('gives settings for after a review that lack the approval its defaults, and keeps the rest', () => {
    const { reviews } = defaultConfig();
    const follow = { instructions: 'Ask me about each change.' };
    const read = (sent: Partial<Config['reviews']['follow']>) =>
      configFromOlderDaemon({ ...defaultConfig(), reviews: { ...reviews, follow: sent } }).reviews
        .follow;
    expect(read(follow)).toEqual({ ...follow, approve: true, approveWithoutReview: false });
    expect(read({ ...follow, approve: false })).toMatchObject({ approve: false });
  });

  it('gives Review alerts without the CI results settings their defaults', () => {
    const {
      ciResults: _results,
      ciRule: _rule,
      ciInstructions: _instructions,
      ...reviews
    } = defaultConfig().reviews;
    expect(configFromOlderDaemon({ ...defaultConfig(), reviews })).toEqual(defaultConfig());
  });

  it('gives review settings without instructions for the start of a review an empty text', () => {
    const { startInstructions: _instructions, ...reviews } = defaultConfig().reviews;
    expect(configFromOlderDaemon({ ...defaultConfig(), reviews })).toEqual(defaultConfig());
  });

  it('keeps the Review alerts that the daemon sends', () => {
    const config: Config = defaultConfig();
    config.reviews.autoFix = true;
    expect(configFromOlderDaemon(config).reviews.autoFix).toBe(true);
  });
});

describe('projectsFromOlderDaemon', () => {
  const project: Project = {
    id: 'p1',
    name: 'Export',
    summary: '',
    ownerId: 'm1',
    createdAt: 1,
    updatedAt: 1,
  };

  it('returns the projects of a daemon that knows them', async () => {
    await expect(projectsFromOlderDaemon(Promise.resolve([project]))).resolves.toEqual([project]);
  });

  it('reads no projects from a daemon that does not know projects.list', async () => {
    const older = Promise.reject(new RpcError('unknown method projects.list', 'unknown_method'));
    await expect(projectsFromOlderDaemon(older)).resolves.toEqual([]);
  });

  it('passes on any other error', async () => {
    const error = new RpcError('projects are not built yet', 'unavailable');
    await expect(projectsFromOlderDaemon(Promise.reject(error))).rejects.toBe(error);
  });
});
