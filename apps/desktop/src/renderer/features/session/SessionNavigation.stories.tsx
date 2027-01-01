import { useEffect, useRef, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useQueryClient } from '@tanstack/react-query';
import type { FakeBridge } from '../../demo/fake-bridge.ts';
import { connectQueries, useOverview, useSessions } from '../../api/queries.ts';
import type { StoryHandlers } from '../../stories/storyBridge.ts';
import { thread } from '../../test/changes.ts';
import { issueDetail, issueItem, prItem, pullRequestDetail } from '../../test/git.ts';
import type { ThreadFocus } from '../changes/focus.ts';
import type { GitTarget } from '../git/target.ts';
import { setWriting } from '../reviews/writing.ts';
import { groupSessions } from '../sidebar/grouping.ts';
import { Sidebar } from '../sidebar/Sidebar.tsx';
import type { SideChoice } from '../terminal/side.ts';
import { DELIVERY_REVIEW, GIFT_REVIEW } from '../tour/demo/reviews-story.ts';
import { reviewsWorld } from '../tour/demo/reviews-world.ts';
import { sessionsWorld } from '../tour/demo/sessions-world.ts';
import { CART, minute, STOREFRONT } from '../tour/demo/story.ts';
import { SessionView, shownTabOf, type Tab } from './SessionView.tsx';
import styles from './SessionNavigation.module.css';

const now = Date.now();
const shop = { repo: 'acme/storefront', ownerSessionId: CART, sessionIds: [CART] };
function handlers(emit: FakeBridge['emit']): StoryHandlers {
  const demo = sessionsWorld(emit);
  return {
    ...demo,
    'changes.get': async (params) => {
      const data = await demo['changes.get']!(params);
      const question = thread({
        sessionId: CART,
        root: STOREFRONT,
        path: 'src/cart/guest-cart.ts',
        fromLine: 8,
        toLine: 8,
        messages: [
          {
            id: 1,
            threadId: 1,
            author: 'you',
            authorName: 'You',
            body: 'When does the saved cart expire?',
            at: now,
            postedToHost: false,
            fromTranscript: false,
          },
        ],
      });
      return { ...data, threads: [question, ...data.threads] };
    },
    'git.get': async (params) => {
      const data = await demo['git.get']!(params);
      const title = 'Expire saved carts after 30 days';
      const body = 'Remove the saved cart when the shopper returns after 30 days.';
      const pr = prItem(216, {
        ...shop,
        key: 'github:acme/storefront#216',
        url: 'https://github.com/acme/storefront/pull/216',
        title,
        mergeStatus: null,
        fetchedAt: now,
        pullRequest: pullRequestDetail({
          state: 'draft',
          body,
          headRefName: 'feat/cart-expiry',
          updatedAt: now,
          reviewDecision: null,
          approvals: 0,
          commits: [{ oid: '12cb7d3', message: title, author: 'alice', committedAt: now }],
        }),
      });
      const issue = issueItem(198, {
        ...shop,
        key: 'github:acme/storefront#198',
        url: 'https://github.com/acme/storefront/issues/198',
        title: 'Cart disappears at sign-in',
        fetchedAt: now,
        issue: issueDetail({
          body: 'I added a mug as a guest. After sign-in my cart was empty.',
          updatedAt: now,
        }),
      });
      return { ...data, items: [...data.items, pr, issue] };
    },
  };
}

function reviewHandlers(emit: FakeBridge['emit']): StoryHandlers {
  const reviews = reviewsWorld(emit);
  return {
    ...reviews,
    'overview.get': async (params) => {
      const data = await reviews['overview.get']!(params);
      if (params.sessionId !== DELIVERY_REVIEW) return data;
      return {
        ...data,
        activity: [
          { id: 2, at: now - 32 * minute, text: 'Sam replied to two of your comments on #209.' },
          { id: 1, at: now - 1440 * minute, text: 'You requested changes on #209.' },
        ].map((event) => ({ ...event, sessionId: DELIVERY_REVIEW, kind: 'event', tone: 'info' })),
      };
    },
    'reviews.get': async (params) => {
      const view = await reviews['reviews.get']!(params);
      if (params.sessionId !== DELIVERY_REVIEW || !view.host) return view;
      return {
        ...view,
        host: {
          ...view.host,
          comments: [
            {
              id: 'delivery-mobile',
              author: { login: 'maya', bot: false },
              body: 'I tried the new date format on a phone. The full date fits on one line.',
              createdAt: now - 15 * minute,
              editedAt: null,
            },
          ],
        },
      };
    },
  };
}

function SessionNavigation({
  start,
  sessionId = CART,
  reviewPanel,
}: {
  start: 'changes' | 'git' | 'review' | 'reviews';
  sessionId?: string;
  reviewPanel?: 'review';
}) {
  const client = useQueryClient();
  useEffect(() => connectQueries(client), [client]);
  const { data: sessions } = useSessions();
  const { data: overview } = useOverview(sessionId);
  const [tab, setTab] = useState<Tab>(start);
  const [side, setSide] = useState<SideChoice | null>({ side: 'activity', request: null });
  const [minimized, setMinimized] = useState(false);
  const [target, setTarget] = useState<GitTarget | null>(null);
  const [focus, setFocus] = useState<ThreadFocus | null>(null);
  const nonce = useRef(0);
  useEffect(() => () => setWriting(sessionId, null), [sessionId]);
  if (!sessions || !overview) return null;
  const open = (next: Tab) => setTab(shownTabOf(next, !!overview.session.review));
  return (
    <div className={styles.workspace}>
      <div className={styles.sidebar} inert>
        <Sidebar
          width={244}
          grouped={groupSessions(sessions)}
          selectedId={sessionId}
          onSelect={() => {}}
          onOpenProject={() => {}}
          onOpenLauncher={() => {}}
          onOpenRestart={() => {}}
          onOpenSettings={() => {}}
        />
      </div>
      <SessionView
        reviewPanel={reviewPanel}
        session={overview.session}
        childCount={0}
        runningBelow={0}
        tab={tab}
        onTab={open}
        focus={focus}
        onFocusHandled={() => setFocus(null)}
        onOpenFile={(path, line) => {
          setFocus({ path, ...(line && { line }), nonce: ++nonce.current });
          open('changes');
        }}
        gitTarget={target}
        onOpenGit={(item) => {
          setTarget({ ...item, nonce: ++nonce.current });
          open('git');
        }}
        onOpenThreads={(prUrl, hostThreadId) => {
          setFocus({ prUrl, ...(hostThreadId && { hostThreadId }), nonce: ++nonce.current });
          open('changes');
        }}
        onShowSession={() => {}}
        connectionEpoch={0}
        shell={{ busy: false, error: null, open: () => {} }}
        onOpenSettings={() => {}}
        shellPlacement={[]}
        onShellPlacement={() => {}}
        side={side}
        onSide={setSide}
        minimized={minimized}
        onMinimized={setMinimized}
      />
    </div>
  );
}

const meta = {
  title: 'Session/Right panel',
  component: SessionNavigation,
  parameters: { bridge: { handlers } },
} satisfies Meta<typeof SessionNavigation>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Changes: Story = { args: { start: 'changes' } };
export const Git: Story = { args: { start: 'git' } };
export const ReviewChanges: Story = {
  args: { start: 'review', sessionId: GIFT_REVIEW },
  parameters: { bridge: { handlers: reviewHandlers } },
};
export const ReviewDraft: Story = {
  args: { start: 'review', sessionId: GIFT_REVIEW, reviewPanel: 'review' },
  parameters: { bridge: { handlers: reviewHandlers } },
};
export const ReviewConcerns: Story = {
  args: { start: 'review', sessionId: DELIVERY_REVIEW, reviewPanel: 'review' },
  parameters: { bridge: { handlers: reviewHandlers } },
};
export const Reviews: Story = {
  args: { start: 'reviews', sessionId: DELIVERY_REVIEW },
  parameters: { bridge: { handlers: reviewHandlers } },
};
