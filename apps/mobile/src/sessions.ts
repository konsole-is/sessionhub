import { isDone } from '../../desktop/src/shared/session-state';
import type { Work } from './session-work';
import { destination } from './repositories';
import type { LauncherEntry, ParamsOf, Session } from '@sessionhub/protocol';
import config from '../app.json';
import icon from '../assets/icon.png';
import logo from '../../desktop/src/main/tray/icons/calm.png';

function image(asset: number | string) {
  return typeof asset === 'string' ? { uri: asset } : asset;
}

export const appName = config.expo.name;
export const mark = image(logo);
export type Choice = ParamsOf<'sessions.choose'>;
export const agents = ['Codex', 'Claude', 'Antigravity'];
export type PlanSelection = { phase: string; steps: { id: string; title: string }[] };

export type SampleSession = Pick<
  Session,
  'id' | 'title' | 'agent' | 'attentionKind' | 'attentionOptions' | 'questionId' | 'done'
> & {
  state: Extract<Session['state'], 'needs_you' | 'working' | 'waiting' | 'idle' | 'ended'>;
  endedAt?: number;
  computer: string;
  activeModel?: string;
  project?: string;
  updated: string;
  message: string;
  exampleId?: string;
  work?: Work;
  destination: LauncherEntry;
  launch?: { prompt: string; plan?: PlanSelection };
  documents?: { name: string; body: string }[];
  links?: { title: string; url: string }[];
  updates?: string[];
  attachment?: { name: string; label: string; source: ReturnType<typeof image> };
  requestedPull?: number;
  replies?: string[];
};

export function sessionGroup(session: SampleSession) {
  if (isDone(session) && session.done?.clearedAt === null) return 'Done';
  return session.state === 'ended' ? 'Ended' : 'Active';
}

export function groupSessions(sessions: SampleSession[]) {
  const groups: Record<'Active' | 'Done' | 'Ended', SampleSession[]> = {
    Active: [],
    Done: [],
    Ended: [],
  };
  for (const session of sessions) groups[sessionGroup(session)].push(session);
  const recentEnd = (a: SampleSession, b: SampleSession) => (b.endedAt ?? 0) - (a.endedAt ?? 0);
  groups.Done.sort((a, b) => b.done!.at - a.done!.at || recentEnd(a, b));
  groups.Ended.sort(recentEnd);
  return groups;
}

export function stopDone(session: SampleSession, now: number): SampleSession {
  if (sessionGroup(session) !== 'Done' || !session.done) return session;
  return {
    ...session,
    state: 'ended',
    endedAt: session.endedAt ?? now,
    updated: 'Now',
    done: { ...session.done, clearedAt: now },
  };
}

export function questionOptions(session: SampleSession) {
  return session.state === 'needs_you' && session.attentionKind === 'question'
    ? (session.attentionOptions ?? [])
    : [];
}

export function withReply(session: SampleSession, reply: string | Choice): SampleSession {
  if (session.state === 'ended') return session;
  let text: string;
  if (typeof reply === 'string') {
    text = reply;
  } else {
    if (reply.sessionId !== session.id || reply.questionId !== session.questionId) return session;
    const option = questionOptions(session)[reply.option];
    if (!option?.trim()) return session;
    text = option;
  }
  return {
    ...session,
    done: null,
    replies: [...(session.replies ?? []), text],
    state: 'working',
    attentionKind: null,
    attentionOptions: null,
    questionId: undefined,
    requestedPull: undefined,
    updated: 'Now',
  };
}

export const samples: SampleSession[] = [
  {
    id: 'icon',
    destination: destination('sessionhub'),
    title: 'Review the app icon',
    project: appName,
    agent: 'Codex',
    computer: 'Workstation',
    state: 'needs_you',
    updated: '2m',
    attentionKind: 'question',
    questionId: 'mobile-icon',
    attentionOptions: ['Keep it', 'Try another icon'],
    message: 'Should we keep the pink octopus on the mobile home screen?',
    updates: [
      'I also checked the icon on a dark background. The outline stays visible at small sizes.',
    ],
    documents: [
      {
        name: 'icon-review.md',
        body: `# App icon review

All six previews kept the full outline at 40, 60 and 76 px. The pink octopus stays visible on both light and dark home screens.

## Device checks

- **iPhone** — The 1024 px export has no transparent pixels.
- **Android** — The foreground fits the round and squircle masks.
- **Foldable** — The icon stays centered after unfolding.

## Before release

Compare the tips of the tentacles on a round launcher with the original artwork in \`icon.png\`. Check the smallest preview first.

The home screen label should read **SessionHub** on both platforms.`,
      },
    ],
    links: [
      {
        title: 'App icon guidelines',
        url: 'https://developer.apple.com/design/human-interface-guidelines/app-icons',
      },
      {
        title: 'Adaptive icons on Android',
        url: 'https://developer.android.com/develop/ui/views/launch/icon_design_adaptive',
      },
    ],
    attachment: { name: 'icon.png', label: `${appName} app icon`, source: image(icon) },
  },
  {
    id: 'checkout',
    destination: destination('storefront'),
    title: 'Choose a checkout layout',
    project: 'Storefront',
    agent: 'Antigravity',
    computer: 'Laptop',
    state: 'needs_you',
    updated: '5m',
    attentionKind: 'question',
    questionId: 'checkout-layout',
    requestedPull: 135,
    message: 'How should the order summary look on small screens?',
  },
  {
    id: 'search',
    destination: destination('sessionhub-api'),
    title: 'Search across projects',
    project: appName,
    agent: 'Codex',
    computer: 'Workstation',
    state: 'working',
    updated: 'Now',
    message: 'I am checking whether archived sessions still appear in search results.',
  },
  {
    id: 'notifications',
    destination: destination('sessionhub'),
    title: 'Group notifications',
    project: appName,
    agent: 'Claude',
    computer: 'Laptop',
    state: 'waiting',
    updated: '8m',
    message: 'The changes are ready for review. I am waiting for the checks to finish.',
  },
  {
    id: 'cart',
    destination: destination('shopping-cart'),
    title: 'Restore the shopping cart',
    project: 'Storefront',
    agent: 'Codex',
    computer: 'Laptop',
    state: 'working',
    updated: '12m',
    message: 'I am testing what happens when a customer reconnects after losing Wi-Fi.',
  },
  {
    id: 'release',
    destination: destination('sessionhub-docs'),
    title: 'Draft release notes',
    agent: 'Antigravity',
    computer: 'Workstation',
    state: 'idle',
    updated: '1h',
    message: 'I drafted the release notes and grouped the fixes by feature.',
  },
  {
    id: 'totals',
    destination: destination('storefront'),
    title: 'Check checkout totals',
    project: 'Storefront',
    agent: 'Claude',
    computer: 'Laptop',
    state: 'idle',
    updated: '2h',
    done: {
      at: 1767160800000,
      clearedAt: null,
      delivered: [],
      leftOut: [],
      summary: 'Verified discounts and rounding for all three checkout sizes.',
    },
    message:
      'The subtotal and discounts now agree on phone and tablet. All twelve examples passed.',
  },
  {
    id: 'stale',
    destination: destination('shopping-cart'),
    title: 'Investigate stale carts',
    project: 'Storefront',
    agent: 'Codex',
    computer: 'Laptop',
    state: 'ended',
    endedAt: 1767157200000,
    updated: '3h',
    message:
      'I reproduced the stale cart after switching accounts. The reconnect test is still open.',
  },
];
