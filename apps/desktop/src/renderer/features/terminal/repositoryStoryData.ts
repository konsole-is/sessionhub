import type { HostItem, ProjectRepository, Session } from '@sessionhub/protocol';
import { now, session } from '../../stories/fixtures.ts';
import { issueDetail, issueItem, prItem, pullRequestDetail } from '../../test/git.ts';

/** The repositories, sessions and items of an invented project. */
export interface Example {
  repositories: ProjectRepository[];
  sessions: Session[];
  items: HostItem[];
}

const hour = 60 * 60 * 1000;
type State = 'open' | 'draft' | 'merged' | 'closed';

function pr(
  repo: string,
  number: number,
  title: string,
  owner: string,
  state: State,
  age: number,
): HostItem {
  return prItem(number, {
    key: `github:${repo}#${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    repo,
    title,
    ownerSessionId: owner,
    sessionIds: [owner],
    fetchedAt: now,
    mergeStatus: null,
    pullRequest: pullRequestDetail({ state, updatedAt: now - age * hour }),
  });
}

function issue(repo: string, number: number, title: string, owner: string, age: number): HostItem {
  return issueItem(number, {
    key: `github:${repo}#${number}`,
    url: `https://github.com/${repo}/issues/${number}`,
    repo,
    title,
    ownerSessionId: owner,
    sessionIds: [owner],
    fetchedAt: now,
    issue: issueDetail({ updatedAt: now - age * hour }),
  });
}

const hub = 'konsole-is/sessionhub';
const hubSessions = [
  ['stands', 'Projects: where the work stands'],
  ['alerts', 'Project alerts in the daemon'],
  ['flash', 'Fix new project session flashing in Active'],
  ['start', 'Start work from a project phase'],
  ['track', 'Show the session on the project track clearly'],
].map(([id, title]) => session({ id: id!, title: title!, cwd: '/work/sessionhub' }));

/** A young project: one repository with work in it, and nothing open. */
export const small: Example = {
  repositories: [
    { name: 'sessionhub', path: '/work/sessionhub' },
    { name: 'camunda', path: '/work/camunda' },
  ],
  sessions: hubSessions,
  items: [
    pr(hub, 646, 'feat(projects): start a session on chosen steps', 'start', 'merged', 2),
    pr(
      hub,
      630,
      'feat(app): show project alerts in the bell and on the project row',
      'alerts',
      'merged',
      3,
    ),
    pr(
      hub,
      644,
      'feat(app): make the session of a project step easy to recognize',
      'track',
      'merged',
      6,
    ),
    pr(hub, 637, 'feat(projects): record in the plan what a step waits for', 'start', 'merged', 9),
    pr(
      hub,
      629,
      'fix(app): show a starting session in its project, not under Active',
      'flash',
      'merged',
      20,
    ),
    pr(
      hub,
      628,
      'feat(daemon): alert the owner when a project waits for them',
      'alerts',
      'merged',
      22,
    ),
    pr(
      hub,
      627,
      'feat(projects): share agreed planning documents without a prompt',
      'stands',
      'merged',
      24,
    ),
    pr(
      hub,
      626,
      'docs(projects): put the design of Projects in one document',
      'stands',
      'merged',
      26,
    ),
    pr(
      hub,
      624,
      'feat(app): start the side panel in the row of the page tabs',
      'stands',
      'merged',
      30,
    ),
  ],
};

const areas = ['export', 'retry', 'schema', 'metrics', 'auth', 'paging', 'cache', 'webhook'];
const verbs = ['add', 'fix', 'speed up', 'document', 'test', 'remove the old', 'log', 'validate'];
const workers = [
  'Move exports to the new API',
  'Retry failed webhooks',
  'Split the billing schema',
  'Roll out the new sign-in',
  'Write the upgrade guide',
  'Add dashboards for the queue',
].map((title, i) => session({ id: 'w' + i, title, cwd: '/work/platform-api' }));

/** Each repository, with its open work and how many pull requests it merged. */
const platform: [name: string, merged: number, open: [string, State][]][] = [
  [
    'platform-api',
    38,
    [
      ['feat(export): stream large exports in parts', 'open'],
      ['fix(webhook): keep the order of retried events', 'open'],
      ['feat(auth): accept the new sign-in token', 'draft'],
    ],
  ],
  ['billing-service', 17, [['refactor(schema): split invoices from payments', 'open']]],
  [
    'web-console',
    24,
    [
      ['feat(sign-in): show the new sign-in page', 'open'],
      ['feat(export): show the progress of an export', 'draft'],
    ],
  ],
  ['webhook-relay', 9, []],
  ['identity-provider', 6, [['feat: issue tokens for service accounts', 'open']]],
  ['infra-live', 14, []],
  ['helm-charts', 5, []],
  ['docs', 11, [['docs: upgrade guide for version 4', 'draft']]],
  ['client-sdk-go', 3, []],
  ['client-sdk-ts', 0, []],
  ['load-tests', 0, []],
];

/** A project with many repositories and a long history. */
export const large: Example = {
  repositories: platform.map(([name]) => ({ name, path: '/work/' + name })),
  sessions: workers,
  items: platform.flatMap(([name, merged, open], r) => {
    const repo = 'acme/' + name;
    const owner = (i: number) => 'w' + ((r + i) % workers.length);
    return [
      ...open.map(([title, state], i) =>
        pr(repo, 900 + i, title, owner(i), state, r * 3 + i * 5 + 1),
      ),
      ...Array.from({ length: merged }, (_, i) =>
        pr(
          repo,
          899 - i,
          `${i % 3 ? 'feat' : 'fix'}: ${verbs[(i * 3 + r) % verbs.length]} ${areas[(i * 5 + r) % areas.length]}`,
          owner(i),
          i % 13 === 7 ? 'closed' : 'merged',
          30 + i * 11 + r * 2,
        ),
      ),
      ...(r % 4 === 0
        ? [issue(repo, 640 + r, 'Exports time out for large accounts', owner(0), 40)]
        : []),
    ];
  }),
};
