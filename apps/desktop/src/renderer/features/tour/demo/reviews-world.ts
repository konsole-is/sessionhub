import {
  defaultConfig,
  type ChangeFile,
  type ConcernGroup,
  type Overview,
  type ReviewComment,
  type ReviewCommentState,
  type ReviewView,
  type Terminal,
} from '@sessionhub/protocol';
import { waitingIn } from '../../reviews/review.ts';
import type { FakeBridge, FakeHandlers } from '../../../demo/fake-bridge.ts';
import { deliveryFile, deliveryStatus, deliveryView } from './delivery-review.ts';
import { giftFiles } from './gift-code.ts';
import { giftActivity, giftStatus, giftView } from './gift-review.ts';
import {
  DELIVERY_REVIEW,
  GIFT_REVIEW,
  REVIEW_ROOT,
  demoReviews,
  reviewCandidates,
  reviewRepositories,
} from './reviews-story.ts';
import { demoSessions, launcherEntries } from './story.ts';
import { deliveryScreen, giftScreen } from './terminal.ts';
import { ANSWER_MS, demoThreads } from './threads.ts';

const terminal = (sessionId: string): Terminal => ({
  id: `terminal-${sessionId}`,
  sessionId,
  kind: 'agent',
  title: 'claude',
  cwd: REVIEW_ROOT,
  alive: true,
  usesClaude: true,
});

const verdicts = {
  approve: 'approved',
  request_changes: 'changes_requested',
  comment: 'commented',
} as const;

/** The tour edits #221. A story can make the other review interactive instead. */
export function reviewsWorld(emit: FakeBridge['emit'], activeId = GIFT_REVIEW): FakeHandlers {
  const now = Date.now();
  const gift = giftView(now);
  const delivery = deliveryView(now);
  let sessions = [...demoSessions(now), ...demoReviews(now, gift, delivery)];
  let active = activeId === DELIVERY_REVIEW ? delivery : gift;
  let other = activeId === DELIVERY_REVIEW ? gift : delivery;
  let lastId = 100;
  /** The state of each rejected comment before the user rejected it. */
  const before = new Map<number, ReviewCommentState>();
  const threads = demoThreads({
    sessionId: activeId,
    root: REVIEW_ROOT,
    answer:
      'This answer is part of the demo. In your own review, the agent reads the code and answers here.',
    emit,
  });

  const viewOf = (sessionId: string): ReviewView =>
    sessionId === activeId ? { ...active, threads: threads.list() } : other;
  const change = (patch: Partial<ReviewView>) => {
    active = { ...active, ...patch };
    const { count: waiting, label } = waitingIn(active);
    const turn = active.approval!.waitsOn === 'approved' ? 'approved' : 'author';
    sessions = sessions.map((session) =>
      session.id === activeId
        ? {
            ...session,
            state: waiting > 0 ? 'needs_you' : 'idle',
            attention: label || null,
            attentionKind: waiting > 0 ? 'review' : null,
            review: { ...session.review!, ...(active.reviewedHead && waiting === 0 && { turn }) },
          }
        : session,
    );
    emit('changed', { topic: 'sessions', sessionId: activeId });
    emit('changed', { topic: 'changes', sessionId: activeId });
    if (patch.host) emit('changed', { topic: 'overview', sessionId: activeId });
  };
  const concernsWith = (id: string, group: ConcernGroup) =>
    active.concerns!.map((concern) => (concern.id === id ? { ...concern, group } : concern));
  const hostComment = (body: string) => ({
    id: `demo-comment-${++lastId}`,
    author: { login: 'you', bot: false },
    body,
    createdAt: Date.now(),
    editedAt: null,
  });

  return {
    'config.get': defaultConfig,
    'install.status': () => [],
    'restart.status': () => ({ safe: true, midTurn: [], live: sessions, needsReopen: [] }),
    'projects.list': () => [],
    'sessions.list': () => sessions,
    'launcher.search': () => launcherEntries,
    'worktrees.list': () => [],
    'overview.get': ({ sessionId }): Overview => ({
      session: sessions.find(({ id }) => id === sessionId)!,
      status:
        sessionId === DELIVERY_REVIEW ? deliveryStatus(now) : giftStatus(now, viewOf(sessionId)),
      lastMessage: null,
      children: [],
      artifacts: [],
      activity: sessionId === GIFT_REVIEW ? giftActivity(now) : [],
    }),
    'terminals.list': ({ sessionId }) => [terminal(sessionId)],
    'terminals.attach': ({ terminalId }) => ({
      buffer: terminalId === terminal(DELIVERY_REVIEW).id ? deliveryScreen : giftScreen,
    }),
    'terminals.detach': () => null,
    'terminals.resize': () => null,
    // The demo terminal takes no input.
    'terminals.write': () => null,
    'files.locate': () => [],
    'files.openInEditor': () => {
      throw new Error(
        'The demo has no files on your disk. In your own review, this opens your editor.',
      );
    },
    'files.setReviewed': ({ path, reviewed }) => {
      const mark = (file: ChangeFile) => (file.path === path ? { ...file, reviewed } : file);
      change({
        workspace: {
          ...active.workspace,
          changes: active.workspace.changes.map((each) => ({
            ...each,
            files: each.files.map(mark),
          })),
        },
      });
      return null;
    },
    'git.get': () => ({ items: [], hosts: [], threads: [] }),
    ...threads.handlers,

    'reviews.repositories': () => reviewRepositories,
    'reviews.requested': () => ({ pullRequests: reviewCandidates, incomplete: null }),
    'reviews.openPullRequests': () => reviewCandidates,
    'reviews.resolveLink': () => null,
    'reviews.get': ({ sessionId }) => viewOf(sessionId),
    'reviews.readFile': ({ sessionId, path, side }) => ({
      content:
        side === 'base'
          ? null
          : sessionId === DELIVERY_REVIEW
            ? deliveryFile.current
            : (giftFiles.get(path) ?? null),
    }),
    'reviews.readCommitFile': ({ sessionId, path }) => ({
      content:
        sessionId === DELIVERY_REVIEW ? deliveryFile.reviewed : (giftFiles.get(path) ?? null),
      gone: false,
    }),
    'reviews.newComments': ({ sessionIds }) =>
      sessionIds.map((sessionId) => ({ sessionId, ids: viewOf(sessionId).newComments ?? [] })),
    // The comments stay new, because the last stop explains their marks.
    'reviews.markSeen': () => null,
    'reviews.addDraft': (draft) => {
      const thread =
        'replyTo' in draft ? active.hostThreads.find(({ id }) => id === draft.replyTo) : undefined;
      const added: ReviewComment = {
        id: ++lastId,
        ...('replyTo' in draft
          ? {
              path: thread!.path,
              fromLine: thread!.startLine,
              toLine: thread!.line,
              replyTo: draft.replyTo,
            }
          : { path: draft.path, fromLine: draft.fromLine, toLine: draft.toLine, replyTo: null }),
        body: draft.body,
        origin: draft.origin,
        state: 'draft',
        outdated: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      change({ comments: [...active.comments, added] });
      return added;
    },
    'reviews.updateComment': ({ id, action, body, proposed }) => {
      const comment = active.comments.find((each) => each.id === id)!;
      if (action === 'delete') {
        change({ comments: active.comments.filter((each) => each !== comment) });
        return null;
      }
      if (action === 'reject') before.set(id, comment.state);
      const state = {
        accept: 'draft',
        edit: proposed ? comment.state : 'draft',
        reject: 'rejected',
        undo: before.get(id) ?? 'proposed',
        restore: comment.state,
      } as const;
      const updated: ReviewComment = {
        ...comment,
        state: state[action],
        body: action === 'edit' && body !== undefined ? body : comment.body,
        updatedAt: Date.now(),
      };
      change({ comments: active.comments.map((each) => (each === comment ? updated : each)) });
      return updated;
    },
    'reviews.propose': () => {
      change({ suggestions: { state: 'asked', at: Date.now(), found: 0 } });
      setTimeout(
        () => change({ suggestions: { state: 'done', at: Date.now(), found: 0 } }),
        ANSWER_MS,
      );
      return true;
    },
    'reviews.setOverall': ({ body, proposed }) => {
      change({
        overall: {
          body,
          event: active.proposedReview?.event ?? active.overall?.event ?? null,
          by: 'you',
          at: Date.now(),
          head: active.head,
          base: active.base,
          ...(proposed ? { proposed } : {}),
        },
        proposedReview: null,
      });
      return null;
    },
    'reviews.useProposedOverall': () => {
      const { body, event, at, head, base } = active.proposedReview!;
      change({ overall: { body, event, by: 'agent', at, head, base }, proposedReview: null });
      return null;
    },
    'reviews.discard': () => {
      change({ overall: null, proposedReview: null, comments: [], suggestions: null });
      return null;
    },
    'reviews.reply': ({ target, body, settle }) => {
      const added = hostComment(body);
      if (target.kind === 'thread')
        change({
          concerns: concernsWith(target.threadId, settle ? 'settled' : 'waiting'),
          hostThreads: active.hostThreads.map((thread) =>
            thread.id === target.threadId
              ? { ...thread, comments: [...thread.comments, added] }
              : thread,
          ),
        });
      else change({ host: { ...active.host!, comments: [...active.host!.comments, added] } });
      return null;
    },
    'reviews.resolveThread': ({ threadId, resolved }) => {
      change({
        concerns: concernsWith(threadId, resolved ? 'settled' : 'waiting'),
        hostThreads: active.hostThreads.map((thread) =>
          thread.id === threadId
            ? { ...thread, resolved, resolvedBy: resolved ? 'you' : null }
            : thread,
        ),
      });
      return null;
    },
    'reviews.settle': ({ id, settled }) => {
      change({ concerns: concernsWith(id, settled ? 'settled' : 'waiting') });
      return null;
    },
    'reviews.setWriting': () => null,
    'reviews.setPermission': ({ sessionId, permission }) => {
      const approval = { ...viewOf(sessionId).approval!, permission };
      if (sessionId === activeId) change({ approval });
      else {
        other = { ...other, approval };
        emit('changed', { topic: 'changes', sessionId });
      }
      return null;
    },
    'reviews.setReminder': ({ sessionId, on }) => {
      const reminder = { ...viewOf(sessionId).reminder!, on };
      if (sessionId === activeId) change({ reminder });
      else {
        other = { ...other, reminder };
        emit('changed', { topic: 'changes', sessionId });
      }
      return null;
    },
    'reviews.submit': ({
      event,
      body,
      head,
      undecided: dropped = [],
      approveWhenSettled = false,
      remindEarly = false,
    }) => {
      const reviewId = `demo-sent-${++lastId}`;
      const drafts = active.comments.filter(({ state }) => state === 'draft');
      const threadOf = ({ id }: ReviewComment) => `demo-thread-${id}`;
      const started = drafts.filter(({ replyTo }) => replyTo === null);
      const replies = (threadId: string) =>
        drafts
          .filter(({ replyTo }) => replyTo === threadId)
          .map((draft) => hostComment(draft.body));
      change({
        reviewedHead: head,
        changedSinceReview: [],
        approval: {
          ...active.approval!,
          permission: approveWhenSettled ? 'after_review' : 'ask',
          onSubmit: approveWhenSettled,
          waitsOn: event === 'approve' ? 'approved' : started.length > 0 ? 'concerns' : 'author',
        },
        reminder: { ...active.reminder!, on: remindEarly, onSubmit: remindEarly },
        overall: null,
        proposedReview: null,
        comments: active.comments.filter(
          ({ id, state }) => state === 'proposed' && !dropped.includes(id),
        ),
        concerns: [
          ...active.concerns!,
          ...started.map(
            (draft) => ({ id: threadOf(draft), kind: 'thread', group: 'waiting' }) as const,
          ),
        ],
        hostThreads: [
          ...active.hostThreads.map((thread) => ({
            ...thread,
            comments: [...thread.comments, ...replies(thread.id)],
          })),
          ...started.map((draft) => ({
            id: threadOf(draft),
            path: draft.path,
            startLine: draft.fromLine,
            line: draft.toLine,
            originalStartLine: draft.fromLine,
            originalLine: draft.toLine,
            resolved: false,
            outdated: false,
            reviewId,
            comments: [hostComment(draft.body)],
          })),
        ],
        host: {
          ...active.host!,
          sentReviews: [
            ...active.host!.sentReviews,
            {
              id: reviewId,
              author: { login: 'you', bot: false },
              state: verdicts[event],
              body,
              submittedAt: Date.now(),
              commitOid: head,
            },
          ],
        },
      });
      return { submitted: drafts.length, reviewId };
    },
  };
}
