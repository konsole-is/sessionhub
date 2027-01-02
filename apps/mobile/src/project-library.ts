export type Version = {
  body: string;
  notes?: string;
  author: string;
  date: string;
  reason: string;
  decision?: string;
};
export type Section = {
  title: string;
  shared?: boolean;
  sessions: string[];
  versions: Version[];
};
export type Edit = { section: string; base: number; body: string };
export type Proposal = {
  reason: string;
  alternatives: string;
  consequences: string;
  date: string;
  edits: Edit[];
  sessions: string[];
};
export type Comment = {
  author: string;
  revision: number;
  text: string;
  target?: string;
  date: string;
};
export type Verdict = 'Accepted' | 'Rejected';
export type Decision = {
  id: string;
  title: string;
  author: string;
  status: 'Pending' | Verdict;
  revisions: Proposal[];
  comments: Comment[];
  related: string[];
};
export type Draft = { text: string; target?: string };
export type Library = {
  summary: string;
  sections: Section[];
  decisions: Decision[];
  drafts: Record<string, Draft | undefined>;
};

const questions = 'Unanswered questions';
const alerts = 'Notification groups';
const search = 'Session search';
const icons = 'Home screen artwork';
const visible =
  'Show unanswered questions in Alerts. Open the corresponding session when the owner taps a question.';
const grouped =
  'Send one alert per question. Repeated updates to the same question can replace the earlier notification.';
const initialQuestions = 'Only show the most recent question from each session.';
const initialSearch = 'Search session titles on the active computer.';
const allSearch =
  'Search across paired computers by session title, project, repository or agent. Keep archived sessions out of ordinary results.';
const initialIcon =
  'Use the pink octopus on both platforms. Keep the outline inside the Android safe area.';
const firstProposal: Proposal = {
  reason: 'A busy session can push a question off screen before the owner sees it.',
  alternatives: 'Keep the list in Alerts or pin one question above the chat.',
  consequences: 'A second open question still requires a trip to Alerts.',
  date: 'Dec 29',
  sessions: ['notifications'],
  edits: [
    {
      section: questions,
      base: 2,
      body: 'Pin the newest question above the conversation until the owner answers it.',
    },
  ],
};

const mobile: Library = {
  summary:
    'Bring the desktop session list to phones and tablets. Review the app icon, search across checkouts and keep unanswered questions visible while agents work.',
  drafts: {},
  sections: [
    {
      title: questions,
      shared: true,
      sessions: [],
      versions: [
        { body: initialQuestions, author: 'Codex', date: 'Dec 20', reason: 'First design' },
        {
          body: visible,
          notes:
            'An agent can ask about an icon and then continue testing. A later progress update must leave the question and its answers in reach.',
          author: 'Claude',
          date: 'Dec 26',
          reason: 'Keep every open request visible in Alerts.',
          decision: '012',
        },
      ],
    },
    {
      title: 'Connected computers',
      shared: true,
      sessions: [],
      versions: [
        {
          body: 'Show the computer that owns each session. If the connection drops, keep the last update visible and mark that computer offline. Keep the owner’s draft on this device.',
          notes: 'A laptop can be offline while the workstation continues to run agents.',
          author: 'Codex',
          date: 'Dec 19',
          reason: 'Initial access rules',
        },
      ],
    },
    {
      title: alerts,
      sessions: ['notifications'],
      versions: [
        {
          body: grouped,
          notes:
            'The notification opens the request it represents, even after another agent posts an update.',
          author: 'Claude',
          date: 'Dec 24',
          reason: 'Limit repeat notifications.',
        },
      ],
    },
    {
      title: search,
      sessions: ['search'],
      versions: [
        { body: initialSearch, author: 'Codex', date: 'Dec 20', reason: 'First search view' },
        {
          body: allSearch,
          author: 'Codex',
          date: 'Dec 25',
          reason: 'Support multiple workspaces.',
          decision: '011',
          notes:
            'For two checkouts named dashboard, show the parent folder and computer in each result.',
        },
      ],
    },
    {
      title: icons,
      sessions: ['icon'],
      versions: [
        {
          body: initialIcon,
          author: 'Codex',
          date: 'Dec 28',
          reason: 'Use one identity across devices.',
          notes: 'Check the icon on light and dark wallpapers at 40, 60 and 76 px.',
        },
      ],
    },
    {
      title: 'Foldable layout',
      sessions: ['search', 'icon'],
      versions: [
        {
          body: 'On a narrow phone, keep the selected session in front. When the screen expands, show the session list beside it. Preserve the selected file, filter and unsent prompt.',
          author: 'Codex',
          date: 'Dec 27',
          reason: 'Support changes in screen size.',
        },
      ],
    },
  ],
  decisions: [
    {
      id: '014',
      title: 'Keep every open question within reach',
      status: 'Pending',
      author: 'Claude',
      related: ['012', '010'],
      revisions: [
        firstProposal,
        {
          date: 'Dec 30',
          reason:
            'Two agents can ask for input while you are reading a long reply. Group requests by session and keep a direct route to each unanswered question.',
          alternatives:
            'A single pinned question is compact, but it can hide an older request. Sending a separate alert for every update makes a busy session noisy.',
          consequences:
            'The count changes as you answer on either device. Opening a group shows all outstanding questions for that session.',
          sessions: ['notifications', 'search'],
          edits: [
            {
              section: questions,
              base: 2,
              body: 'Keep every question until it is answered or withdrawn. Show the count in Chat and let the owner open any pending request.',
            },
            {
              section: alerts,
              base: 1,
              body: 'Group alerts by session. Keep each unanswered question as a separate item in the group.',
            },
          ],
        },
      ],
      comments: [
        {
          author: 'You',
          revision: 1,
          date: 'Dec 29',
          text: 'What happens if a second question arrives while I am reading the first one?',
        },
        {
          author: 'Claude',
          revision: 2,
          date: 'Dec 30',
          target: questions,
          text: 'The new revision keeps both in the list. The count drops only when a question is answered or withdrawn.',
        },
      ],
    },
    {
      id: '013',
      title: 'Use a separate Android foreground',
      status: 'Pending',
      author: 'Codex',
      related: [],
      comments: [],
      revisions: [
        {
          date: 'Dec 29',
          reason: 'Round launchers clip the outer tentacles when the full square image is used.',
          alternatives:
            'Shrink the artwork on every platform or export a separate foreground for Android.',
          consequences: 'One additional asset needs to pass the preview checks.',
          sessions: ['icon'],
          edits: [
            {
              section: icons,
              base: 1,
              body: 'Use the full pink octopus on iOS. Export a transparent Android foreground that fits the circular and squircle masks.',
            },
          ],
        },
      ],
    },
    {
      id: '012',
      title: 'Keep unanswered requests in Alerts',
      status: 'Accepted',
      author: 'Claude',
      related: ['010'],
      comments: [],
      revisions: [
        {
          date: 'Dec 26',
          reason: 'A newer question should never replace one the owner still needs to answer.',
          alternatives: 'Ask the owner to find older requests in Chat.',
          consequences: 'Alerts needs a row for each open request.',
          sessions: ['notifications'],
          edits: [{ section: questions, base: 1, body: visible }],
        },
      ],
    },
    {
      id: '011',
      title: 'Search all paired computers',
      status: 'Accepted',
      author: 'Codex',
      related: [],
      comments: [],
      revisions: [
        {
          date: 'Dec 25',
          reason: 'The owner can remember a repository without remembering which computer runs it.',
          alternatives: 'Filter by computer before searching.',
          consequences: 'Results must include the machine and checkout.',
          sessions: ['search'],
          edits: [{ section: search, base: 1, body: allSearch }],
        },
      ],
    },
    {
      id: '010',
      title: 'Dismiss a request when chat opens',
      status: 'Rejected',
      author: 'Claude',
      related: ['012'],
      comments: [
        {
          author: 'You',
          revision: 1,
          date: 'Dec 23',
          text: 'Reading a question does not mean I have answered it.',
        },
      ],
      revisions: [
        {
          date: 'Dec 23',
          reason: 'Reduce the number of badges on the home screen.',
          alternatives: 'Keep them until a reply arrives.',
          consequences: 'A request may disappear before it has an answer.',
          sessions: ['notifications'],
          edits: [
            { section: questions, base: 1, body: 'Clear the badge when the owner opens Chat.' },
          ],
        },
      ],
    },
  ],
};

const storefront: Library = {
  summary: 'Keep checkout usable on a small screen and preserve the cart when a connection drops.',
  drafts: {},
  sections: [
    {
      title: 'Order summary',
      sessions: ['checkout'],
      versions: [
        {
          body: 'Display the order total below the shipping address.',
          author: 'Antigravity',
          date: 'Dec 20',
          reason: 'Initial checkout flow',
        },
      ],
    },
    {
      title: 'Offline cart',
      sessions: ['cart'],
      versions: [
        {
          body: 'Save the cart on the device until the store reconnects. Restore each item only once.',
          author: 'Codex',
          date: 'Dec 22',
          reason: 'Handle interrupted checkouts',
        },
      ],
    },
  ],
  decisions: [
    {
      id: '008',
      title: 'Keep the total visible during address edits',
      author: 'Antigravity',
      status: 'Pending',
      comments: [],
      related: [],
      revisions: [
        {
          date: 'Dec 28',
          reason: 'On a small phone the keyboard can cover the order total.',
          alternatives: 'Move the total to a separate confirmation screen.',
          consequences: 'The compact summary uses one row above the keyboard.',
          sessions: ['checkout'],
          edits: [
            {
              section: 'Order summary',
              base: 1,
              body: 'Keep the order total visible above the keyboard while the address changes.',
            },
          ],
        },
      ],
    },
  ],
};

const empty: Library = {
  summary: 'No project summary yet.',
  sections: [],
  decisions: [],
  drafts: {},
};
export function sampleLibrary(name: string) {
  return name === 'SessionHub' ? mobile : name === 'Storefront' ? storefront : empty;
}

export function recordReview(
  library: Library,
  id: string,
  revision: number,
  verdict?: Verdict,
  ask = false,
): Library {
  const decision = library.decisions.find((d) => d.id === id);
  if (
    !decision ||
    revision !== decision.revisions.length ||
    (verdict && decision.status !== 'Pending')
  )
    return library;
  const draft = library.drafts[id];
  const text = draft?.text.trim();
  if (!text && !verdict) return library;
  const proposal = decision.revisions[revision - 1]!;
  if (
    verdict === 'Accepted' &&
    proposal.edits.some(
      (edit) =>
        library.sections.find((s) => s.title === edit.section)?.versions.length !== edit.base,
    )
  )
    return library;
  const comments = [...decision.comments];
  if (text)
    comments.push({
      author: 'You',
      date: 'Now',
      revision,
      text: ask ? '@agent ' + text : text,
      target: draft?.target,
    });
  if (ask)
    comments.push({
      author: 'Agent preview',
      date: 'Now',
      revision,
      text: 'This preview keeps your question on this device. No agent was contacted.',
    });
  const sections =
    verdict !== 'Accepted'
      ? library.sections
      : library.sections.map((section) => {
          const edit = proposal.edits.find((e) => e.section === section.title);
          if (!edit) return section;
          const change = {
            body: edit.body,
            notes: section.versions.at(-1)?.notes,
            author: decision.author,
            date: 'Now',
            reason: decision.title,
            decision: id,
          };
          return { ...section, versions: [...section.versions, change] };
        });
  return {
    ...library,
    sections,
    drafts: { ...library.drafts, [id]: undefined },
    decisions: library.decisions.map((d) =>
      d === decision ? { ...d, comments, status: verdict ?? d.status } : d,
    ),
  };
}
