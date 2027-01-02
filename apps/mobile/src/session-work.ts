import type { SampleSession } from './sessions';
import type { GitState } from './git-items';
import type { ThreadState } from './review-threads';

export const sessionTabs = ['Chat', 'Overview', 'Git'] as const;
export type SessionTab = (typeof sessionTabs)[number] | 'Terminal' | 'Changes';
export type Shell = { id: number; command: string; output: string[] };
export const panels = ['Activity', 'Phases', 'Artifacts', 'Repositories'] as const;
export type Panel = (typeof panels)[number];
export type RepositoryView = {
  filter?: GitState['filter'];
  query?: string;
  expanded?: Record<string, boolean>;
  past?: Record<string, number>;
};
export type SessionView = {
  threads?: Record<string, ThreadState>;
  reviewLine?: { path: string; line: number };
  repositories?: RepositoryView;
  panel?: Panel;
  artifactFilter?: 'All' | 'Files' | 'Links';
  document?: string;
  expandedPhases?: string[];
  tab?: SessionTab;
  file?: string;
  diffExpanded?: boolean;
  reviewed?: string[];
  notes?: Record<string, string>;
  noteDrafts?: Record<string, { key: string; text: string } | undefined>;
  shells?: Shell[];
  activeShell?: number;
  nextShell?: number;
  git?: GitState;
};
export type UpdateView = (patch: Partial<SessionView>) => void;

type FileDetails = {
  excerpt?: string;
  change?: { id: string; title: string; summary: string };
  note?: string;
  testOf?: string;
};

export function diffLines(lines: string[], before = 1, after = 1) {
  return lines.map((line) => ({
    sign: line[0],
    code: line.slice(1),
    before: line.startsWith('+') ? undefined : before++,
    after: line.startsWith('-') ? undefined : after++,
  }));
}

function file(path: string, lines: string[], details: FileDetails = {}) {
  return {
    path,
    ...details,
    added: lines.filter((line) => line.startsWith('+')).length,
    removed: lines.filter((line) => line.startsWith('-')).length,
    lines: diffLines(lines),
  };
}
export type ChangedFile = ReturnType<typeof file>;

const labelChange = {
  id: 'label',
  title: 'Update the home screen label',
  summary: 'Show SessionHub as one word on the home screen so it matches the name in the app.',
};

const iconWork = {
  branch: 'feat/app-icon',
  summary: 'Use the pink octopus on the home screen and keep it legible at small sizes.',
  steps: [
    'Export the icon at 1024 px',
    'Check the light and dark previews',
    'Confirm the final artwork',
  ],
  files: [
    file(
      'app.json',
      [
        ' {',
        '   "expo": {',
        '     "name": "SessionHub",',
        '     "slug": "sessionhub",',
        '-    "icon": "./assets/default.png",',
        '+    "icon": "./assets/icon.png",',
        '     "ios": {',
        '+      "supportsTablet": true,',
        '+      "icon": "./assets/icon.png",',
        '       "buildNumber": "1"',
        '     },',
        '     "android": {',
        '-      "backgroundColor": "#FFFFFF"',
        '+      "adaptiveIcon": {',
        '+        "foregroundImage": "./assets/octopus.png",',
        '+        "backgroundColor": "#191A29"',
        '+      }',
        '     }',
        '   }',
        ' }',
      ],
      {
        change: {
          id: 'icons',
          title: 'Set the app icons',
          summary:
            'Use the full icon on iOS and let Android fit the octopus to each launcher shape.',
        },
        note: 'The separate Android foreground keeps the tentacles inside the mask.',
      },
    ),
    file(
      'src/brand.ts',
      [
        ' export const brand = {',
        "-  name: 'Session Hub',",
        "+  name: 'SessionHub',",
        '-  cornerRadius: 12,',
        '+  cornerRadius: 16,',
        "+  background: '#191A29',",
        ' };',
      ],
      {
        change: labelChange,
        note: 'The preview also uses the new corner radius and dark background to match the launcher.',
      },
    ),
    file(
      'src/brand.test.ts',
      [
        " import { brand } from './brand';",
        ' ',
        " test('home screen label', () => {",
        "-  expect(brand.name).toBe('Session Hub');",
        "+  expect(brand.name).toBe('SessionHub');",
        ' });',
      ],
      {
        change: labelChange,
        testOf: 'src/brand.ts',
        note: 'This assertion catches the old spelling with a space between Session and Hub.',
      },
    ),
  ],
};
export type Work = typeof iconWork & { repo: string; report: string; events: WorkEvent[] };
type WorkEvent = { time: string; title: string; command: string; result: string };

const iconEvents: WorkEvent[] = [
  {
    time: '09:12',
    title: 'Exported the master icon',
    command: 'pnpm icons export --size 1024',
    result: 'assets/icon.png   1024 × 1024   sRGB',
  },
  {
    time: '09:17',
    title: 'Generated the Android foreground',
    command: 'pnpm icons mask --android',
    result: 'assets/octopus.png   safe area 66 × 66 dp',
  },
  {
    time: '09:23',
    title: 'Checked the home screen label',
    command: 'pnpm vitest run src/brand.test.ts',
    result: 'PASS  src/brand.test.ts   3 tests   182 ms',
  },
  {
    time: '09:25',
    title: 'Compared light and dark previews',
    command: 'pnpm icons preview --sizes 40,60,76',
    result: '6 previews rendered · 0 clipped edges',
  },
  {
    time: '09:31',
    title: 'Opened pull request #84',
    command: 'gh pr view 84',
    result: '#84  Review the app icon  ·  draft\nfeat/app-icon → main',
  },
];

const examples: Record<string, typeof iconWork> = {
  icon: iconWork,
  checkout: {
    branch: 'feat/checkout-summary',
    summary: 'Keep the order total visible while a customer edits their address on a small screen.',
    steps: ['Compare checkout widths', 'Build a compact summary', 'Choose the default layout'],
    files: [
      file('src/summary.ts', [
        ' export function summary(width: number) {',
        "-  return 'expanded';",
        "+  return width < 480 ? 'compact' : 'expanded';",
        ' }',
      ]),
      file('src/checkout.css', [
        ' .order-total {',
        '-  position: static;',
        '+  position: sticky;',
        '+  bottom: 0;',
        ' }',
      ]),
    ],
  },
  search: {
    branch: 'fix/session-search',
    summary: 'Filter sessions by project and keep archived sessions out of ordinary results.',
    steps: ['Reproduce the search result', 'Filter archived sessions', 'Run the search tests'],
    files: [
      file('src/search.ts', [
        ' export function matches(row: Session, query: string) {',
        '-  return row.title.includes(query);',
        '+  if (row.archived) return false;',
        '+  return [row.title, row.project].some(value =>',
        '+    value?.includes(query),',
        '+  );',
        ' }',
      ]),
    ],
  },
  notifications: {
    branch: 'feat/group-alerts',
    summary: 'Group repeated notifications while keeping each pending question visible.',
    steps: ['Identify repeated alerts', 'Group by request', 'Check the alert count'],
    files: [
      file('src/alerts.ts', [
        ' export function key(alert: Alert) {',
        '-  return alert.sessionId;',
        '+  return [alert.sessionId, alert.requestId].join("/");',
        ' }',
      ]),
    ],
  },
  cart: {
    branch: 'fix/restore-cart',
    summary: 'Restore saved items when the store reconnects after a network interruption.',
    steps: ['Capture the offline cart', 'Restore items on reconnect', 'Test a second reconnect'],
    files: [
      file('src/cart.ts', [
        ' export async function reconnect() {',
        '-  await loadCart();',
        '+  const cart = await loadCart();',
        '+  restore(cart.items);',
        ' }',
      ]),
    ],
  },
  totals: {
    branch: 'test/checkout-totals',
    summary: 'Check that discounts and rounding match at every size.',
    steps: ['Collect the checkout examples', 'Compare totals at each width', 'Check rounding'],
    files: [],
  },
  stale: {
    branch: 'fix/stale-cart',
    summary: 'Find out why switching accounts can restore an old cart.',
    steps: ['Reproduce the account switch', 'Test the next reconnect'],
    files: [],
  },
  release: {
    branch: 'docs/release-notes',
    summary: 'Summarize fixes for the next release.',
    steps: ['Read the commits', 'Group fixes by feature', 'Draft the release notes'],
    files: [
      file('CHANGELOG.md', [
        ' # Release notes',
        ' ',
        '+## Sessions',
        '+Search now skips archived sessions.',
        '+Grouped alerts keep separate questions visible.',
      ]),
    ],
  },
};

export function sessionWork(session: SampleSession): Work {
  if (session.work) return session.work;
  if (session.launch)
    return {
      repo: session.destination.name,
      branch: session.destination.kind === 'folder' ? '' : 'main',
      files: [],
      steps: session.launch.plan?.steps.map((step) => step.title) ?? [],
      summary: session.launch.prompt,
      report: session.message,
      events: [],
    };
  const match = examples[session.exampleId ?? session.id] ?? iconWork;
  const icon = match === iconWork;
  return {
    ...match,
    repo: session.destination.name,
    report: icon
      ? 'The icon passed the size and contrast checks on light and dark backgrounds. I exported the iOS icon, added the Android foreground and verified the SessionHub label.' +
        (session.state === 'needs_you'
          ? ' The release build is waiting on the artwork decision.'
          : '')
      : session.message,
    events: icon ? iconEvents : [],
  };
}

export function totals(files: ChangedFile[]) {
  return files.reduce(
    (total, file) => ({ added: total.added + file.added, removed: total.removed + file.removed }),
    { added: 0, removed: 0 },
  );
}
