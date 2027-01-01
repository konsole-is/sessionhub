import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Project, RestartStatus, Session } from '@sessionhub/protocol';
import { session } from '../../stories/fixtures.ts';
import {
  claudeConnected,
  claudeIncomplete,
  codexAbsent,
  codexConnected,
  integrationAnswers,
} from '../../stories/integrations.ts';
import { groupSessions } from './grouping.ts';
import { Sidebar } from './Sidebar.tsx';

const sessions: Session[] = [
  session({ id: 's1', title: 'Retry failed restores', state: 'working', createdAt: 1 }),
  session({
    id: 's2',
    title: 'Write the restore tests',
    state: 'needs_you',
    attention: 'Approve the test plan?',
    parentId: 's1',
    createdAt: 2,
  }),
  session({
    id: 's8',
    title: 'List the failed restores',
    state: 'idle',
    parentId: 's1',
    createdAt: 3,
    done: report(),
  }),
  session({
    id: 's3',
    title: 'Fix the cache warmup',
    state: 'waiting',
    attention: 'CI on #118',
    cwd: '/work/widgets-api-3f2a',
    createdAt: 3,
  }),
  session({ id: 's4', title: 'Update the README', state: 'idle', createdAt: 4 }),
  session({ id: 's5', title: 'Rename the config keys', state: 'ended', endedAt: 5, createdAt: 5 }),
  session({ id: 's6', title: 'Add a dark theme', state: 'idle', createdAt: 6, done: report() }),
  session({
    id: 's7',
    title: 'Speed up the sync',
    state: 'ended',
    endedAt: 7,
    createdAt: 7,
    done: report(),
  }),
  session({
    id: 'r1',
    title: 'Review the lease fix',
    state: 'needs_you',
    attention: 'Two proposed comments',
    createdAt: 6,
    review: {
      slug: 'acme/widgets-api',
      number: 412,
      title: 'fix: renew the lease before it expires',
      author: 'sam',
    },
  }),
  session({
    id: 'r2',
    title: 'Review the dark theme',
    state: 'idle',
    createdAt: 7,
    review: {
      slug: 'acme/widgets-web',
      number: 88,
      title: 'feat: dark theme tokens',
      author: 'kim',
      ended: 'merged',
    },
  }),
];

function report() {
  return { delivered: [], leftOut: [], summary: 'Done.', at: 1, clearedAt: null };
}

const restart: RestartStatus = {
  safe: true,
  midTurn: [],
  background: [],
  live: [],
  needsReopen: [],
};

const meta = {
  title: 'Sidebar',
  component: Sidebar,
  args: {
    grouped: groupSessions(sessions),
    selectedId: 's1',
    onSelect: () => {},
    onOpenProject: () => {},
    onOpenLauncher: () => {},
    onOpenRestart: () => {},
    onOpenSettings: () => {},
    width: 280,
  },
  parameters: { bridge: { handlers: { 'restart.status': () => restart } } },
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', height: '100vh' }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Sidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Sessions: Story = {};

export const NoSessions: Story = { args: { grouped: groupSessions([]), selectedId: null } };

/** Unfold Done and Stopped below Reviews, and hover a row, to see Stop and Reopen. */
export const ReviewGroups: Story = {
  args: {
    grouped: groupSessions([
      ...sessions,
      session({
        id: 'r3',
        title: 'Review the cache fix',
        state: 'idle',
        createdAt: 8,
        done: report(),
        review: { slug: 'acme/widgets-api', number: 415, title: 'fix: cache keys', author: 'sam' },
      }),
      session({
        id: 'r4',
        title: 'Review the login page',
        state: 'ended',
        endedAt: 9,
        createdAt: 9,
        review: {
          slug: 'acme/widgets-web',
          number: 91,
          title: 'feat: new login page',
          author: 'kim',
          turn: 'stopped',
        },
      }),
    ]),
  },
};

export const ReviewsTourOffer: Story = {
  args: {
    grouped: groupSessions(sessions.filter((session) => !session.review)),
    offerReviewsTour: true,
  },
  // The offer shows only to a user who did not take the tour and did not dismiss the line.
  beforeEach: () => localStorage.removeItem('walkthrough.tour.reviews'),
};

export const Starting: Story = {
  args: {
    starts: [
      {
        key: 'start-1',
        animation: 'matrix',
        name: 'website',
        cwd: '/work/website',
        agent: 'claude',
        sessionId: null,
        error: null,
        retry: null,
      },
    ],
  },
};

/** Hover a row, or move focus to it, to see its whole title and status line. */
export const LongText: Story = {
  args: {
    grouped: groupSessions([
      session({
        id: 'l1',
        title: 'Shared multi-user sessions with one plan that every agent reads',
        state: 'needs_you',
        attention:
          "Merge the pull request of the sub-session for #194 (#216), now that Copilot's review of it is clean?",
        attentionKind: 'question',
        createdAt: 1,
      }),
      session({
        id: 'l2',
        title: 'Project log and rules',
        state: 'waiting',
        attention: 'Copilot review and CI on #216',
        parentId: 'l1',
        cwd: '/work/sessionhub-01e36c7d',
        createdAt: 2,
      }),
    ]),
    selectedId: 'l1',
  },
};

const exportProject: Project = {
  id: 'story-export',
  name: 'Session export',
  summary: '',
  ownerId: 'owner',
  createdAt: 1,
  updatedAt: 1,
};

const projectSessions: Session[] = [
  session({
    id: 'p-api',
    title: 'Export API',
    state: 'working',
    projectId: exportProject.id,
    repository: { name: 'sessionhub', worktree: 'sessionhub-3f2a' },
    createdAt: 1,
  }),
  session({
    id: 'p-ui',
    title: 'Export button',
    state: 'needs_you',
    attention: 'Approve the button text?',
    projectId: exportProject.id,
    repository: { name: 'sessionhub', worktree: 'sessionhub-7c1d' },
    createdAt: 2,
  }),
  session({
    id: 'p-docs',
    title: 'Export docs',
    state: 'idle',
    projectId: exportProject.id,
    repository: { name: 'sessionhub-site', worktree: null },
    parentId: 'p-api',
    createdAt: 3,
  }),
  session({
    id: 'p-test',
    title: 'Large export test',
    state: 'ended',
    endedAt: 4,
    projectId: exportProject.id,
    repository: { name: 'sessionhub', worktree: null },
    createdAt: 4,
  }),
  session({
    id: 'p-format',
    title: 'Export format check',
    state: 'ended',
    endedAt: 5,
    projectId: exportProject.id,
    repository: { name: 'sessionhub-site', worktree: null },
    createdAt: 5,
  }),
  session({
    id: 'p-schema',
    title: 'Export schema',
    state: 'idle',
    projectId: exportProject.id,
    repository: { name: 'sessionhub', worktree: null },
    createdAt: 6,
    done: report(),
  }),
  session({ id: 'plain', title: 'Update the README', state: 'idle', createdAt: 7 }),
];

/**
 * A project with running, done and stopped sessions, its Done and Stopped groups open. Each row
 * of the project names its repository, and the project name opens the project.
 */
export const ProjectWithDoneAndStoppedSessions: Story = {
  name: 'Project with done and stopped sessions',
  args: {
    grouped: groupSessions(projectSessions, [exportProject]),
    selectedId: 'p-ui',
  },
  beforeEach: () => {
    const keys = ['done', 'stopped'].map((group) => `sidebar.project.${exportProject.id}.${group}`);
    const before = keys.map((key) => [key, localStorage.getItem(key)] as const);
    for (const key of keys) localStorage.setItem(key, 'open');
    return () => {
      for (const [key, value] of before)
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
    };
  },
};

/** A session that starts in a project shows in the group of that project, not under Active. */
export const StartingInProject: Story = {
  name: 'Starting in a project',
  args: {
    grouped: groupSessions(projectSessions, [exportProject]),
    selectedId: 'start-1',
    starts: [
      {
        key: 'start-1',
        animation: 'matrix',
        name: 'website',
        cwd: '/work/website',
        agent: 'claude',
        projectId: exportProject.id,
        sessionId: null,
        error: null,
        retry: null,
      },
    ],
  },
};

/** A decision, a stopped plan change or an answer in the project has an unread alert. */
export const ProjectWithUnreadAlert: Story = {
  args: {
    ...ProjectWithDoneAndStoppedSessions.args,
    alertedProjects: new Set([exportProject.id]),
  },
};

/** A daemon of another version than the app: the notice offers the restart dialog. */
export const OlderDaemon: Story = {
  parameters: {
    bridge: { daemonVersion: '0.1.0', handlers: { 'restart.status': () => restart } },
  },
};

const withIntegrations = (answers: ReturnType<typeof integrationAnswers>): Story => ({
  parameters: { bridge: { handlers: { 'restart.status': () => restart, ...answers } } },
  beforeEach: () => {
    const key = 'install.dismissed.codex:/home/owner/.codex';
    localStorage.removeItem(key);
    return () => localStorage.removeItem(key);
  },
});

/** Every agent works, so the sidebar says nothing about the integrations. */
export const IntegrationsConnected: Story = withIntegrations(
  integrationAnswers([claudeConnected, codexConnected]),
);

/** Codex is on the PATH and not connected. Connect shows what comes next. */
export const IntegrationToConnect: Story = withIntegrations(
  integrationAnswers([claudeConnected, codexAbsent]),
);

/** An update changed the skills, so Claude Code needs a repair. */
export const IntegrationToRepair: Story = withIntegrations(
  integrationAnswers([claudeIncomplete, codexConnected]),
);

/** The repair fails: click Repair to see the reason. */
export const IntegrationRepairFails: Story = withIntegrations(
  integrationAnswers(
    [claudeIncomplete, codexConnected],
    '/home/owner/.claude/settings.json is not valid JSON. Correct it, then try again.',
  ),
);

/** Many folders need a repair: the cards scroll, and the sessions keep their place. */
export const IntegrationsInManyFolders: Story = withIntegrations(
  integrationAnswers(
    ['', '-work', '-home', '-lab', '-old'].map((suffix) => ({
      ...claudeIncomplete,
      configDir: `/home/owner/.claude${suffix}`,
    })),
  ),
);
