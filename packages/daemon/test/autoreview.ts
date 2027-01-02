import { beforeEach } from 'vitest';
import { NOT_FOLLOWED } from '../src/review-sessions/following.ts';
import type { AssessmentInput } from '../src/review-sessions/review-follower.ts';
import { followedReview } from './followed-review.ts';

type Comment = ReturnType<ReturnType<typeof followedReview>['comment']> & {
  pullRequestReview?: { id: string } | null;
};

/** The label of the fake agent, before each text that it sends alone. */
export const LABEL = '[Fake Autoreview]\n\n';

/**
 * `followedReview` of a pull request that nobody reviewed yet and that the agent runs. The host
 * keeps the threads, the replies and the comments of the test between two reads.
 */
export function autoreview({ isOwn = false }: { isOwn?: boolean } = {}) {
  const world = followedReview();
  const { comment, ownReviews, record, thread } = world;
  let talks: Map<string, { nodes: Comment[]; resolvedBy: string | null; reviewId: string | null }>;
  let wide: Comment[];
  /** The answer of the host about each submitted review, by its place. */
  let reviews: ReturnType<typeof ownReviews>;
  let patch: Record<string, unknown>;
  let writes: number;
  /** How many of the submitted reviews are in `reviews`. */
  let sent: number;
  /** The answer of the host as of the last read. */
  let latest: typeof world.env.host.answer;

  /** Makes the host answer each read, also one of the daemon, with what it has at that time. */
  const goLive = () => {
    take();
    const { threads: started, replies } = world.env.host.unpublished ?? {
      threads: [],
      replies: [],
    };
    const pending = (id: string, body: string) => ({
      ...written(id, 'owner', body),
      state: 'PENDING',
    });
    const added = (threadId: string) =>
      replies.flatMap((reply, index) =>
        reply.threadId === threadId ? pending(`P_${index}`, reply.body) : [],
      );
    world.answer(
      [
        ...[...talks].map(([id, { nodes, resolvedBy, reviewId }]) => ({
          ...thread(id, [...nodes, ...added(id)], resolvedBy),
          reviewOf: { nodes: reviewId ? [{ pullRequestReview: { id: reviewId } }] : [] },
        })),
        ...started.map(({ body }, index) => thread(`TP_${index}`, [pending(`CP_${index}`, body)])),
      ],
      {
        reviews: { nodes: reviews },
        comments: { totalCount: wide.length, nodes: wide },
        ownPending: {
          totalCount: world.env.host.pendingTexts || world.env.host.unpublished ? 1 : 0,
        },
        ...patch,
      },
    );
    const { host } = world.env;
    const { answer: now } = host;
    host.answer = (ref) => {
      goLive();
      return latest(ref);
    };
    latest = now;
  };
  const read = async () => {
    goLive();
    await world.env.daemon.reviewPoller.poll();
  };
  const written = (id: string, login: string, body: string) => ({
    ...comment(id, login, body),
    createdAt: new Date().toISOString(),
  });

  beforeEach(async () => {
    talks = new Map();
    wide = [];
    reviews = [];
    patch = {};
    writes = 0;
    sent = 0;
    world.env.daemon.store.updateReview(world.session.id, {
      ...(isOwn ? { author: 'owner', isOwn: true } : {}),
      reviewedHead: null,
      reviewedBase: null,
      coveredReview: null,
      following: { ...NOT_FOLLOWED, permission: 'autoreview' },
    });
    if (isOwn) {
      const known = world.env.host.reviewable.get('acme/widgets#1')!;
      world.env.host.reviewable.set('acme/widgets#1', {
        ...known,
        author: 'owner',
        viewerIsAuthor: true,
      });
      patch = { author: { login: 'owner', __typename: 'User' } };
    }
    await read();
  });

  const write = (id: string, login: string, body: string) => {
    const { nodes } = talks.get(id)!;
    nodes.push(written(`${id}_${nodes.length}`, login, body));
  };

  /** Puts what the daemon wrote since the last call into the pull request. */
  const take = () => {
    const { submitted, writes: all } = world.env.host;
    const made = ownReviews().slice(1);
    for (let index = sent; index < submitted.length; index += 1) {
      const { body, threads, replies } = submitted[index]!;
      patch = { ...patch, ownRequest: null };
      const reviewId = made[index]!.id;
      reviews.push({
        ...made[index]!,
        body,
        comments: { totalCount: threads.length + replies.length },
      } as (typeof reviews)[number]);
      sent += 1;
      for (const each of threads)
        talks.set(`T_${talks.size + 1}`, {
          nodes: [
            {
              ...written(`C_${talks.size + 1}`, 'owner', each.body),
              pullRequestReview: { id: reviewId },
            },
          ],
          resolvedBy: null,
          reviewId,
        });
      for (const [at, reply] of replies.entries())
        talks.get(reply.threadId)!.nodes.push({
          ...written(`A_${index}_${at}`, 'owner', reply.body),
          pullRequestReview: { id: reviewId },
        });
    }
    for (const write of all.slice(writes)) {
      const [what, id] = write.split(' ') as [string, string];
      if (what === 'resolve') talks.get(id)!.resolvedBy = 'owner';
      if (what === 'unresolve') talks.get(id)!.resolvedBy = null;
    }
    writes = all.length;
  };

  /** Reads the pull request and lets the daemon send all that is due, until nothing is. */
  const settle = async () => {
    const { roundSender, reviewApprover, reviewReminder } = world.env.daemon;
    let before: number;
    await read();
    do {
      before = world.env.host.submitted.length + world.env.host.writes.length;
      await roundSender.run(world.session.id);
      await reviewApprover.run(world.session.id);
      await reviewReminder.run(world.session.id);
      await read();
    } while (before !== world.env.host.submitted.length + world.env.host.writes.length);
  };

  /** The agent proposes a comment on the changed line, and `points` for the overall comment. */
  const propose = (body: string | null, points: string[] = []) => {
    const { head, base, baseRefName } = record();
    return world.env.daemon.mcp.call(
      { sessionEnv: world.session.id, parentPid: 0 },
      'propose_review_comments',
      {
        head,
        base,
        base_branch: baseRefName,
        comments: body === null ? [] : [{ path: 'changed.txt', line: 2, body }],
        ...(points.length > 0 ? { points } : {}),
      },
    );
  };

  return {
    world,
    propose,
    read,
    settle,
    /** The reviews that the host got, oldest first. */
    submitted: () => world.env.host.submitted,
    /** The threads that the daemon resolved and reopened, in order. */
    resolves: () => world.env.host.writes.filter((write) => /^(un)?resolve /.test(write)),
    /** The agent answers the last message, and the daemon sends what is due. */
    assess: async (input: Partial<AssessmentInput> = {}) => {
      const answer = await world.assess(input);
      await settle();
      return answer;
    },
    /** `login` writes in the thread `id`. */
    say: async (id: string, login: string, body: string) => {
      write(id, login, body);
      await read();
    },
    /** As `say`, but the daemon does not read it yet. */
    write,
    /** `login` comments on the whole pull request. */
    comment: async (id: string, login: string, body: string) => {
      wide.push(written(id, login, body));
      await read();
    },
    resolve: async (id: string, login: string) => {
      talks.get(id)!.resolvedBy = login;
      await read();
    },
    /** The owner approves the head on the host, by hand. */
    approveAsOwner: async () => {
      const at = new Date().toISOString();
      reviews.push(world.ownReview('PRR_OWN', 'APPROVED', world.env.repo.head, at));
      await read();
    },
    /** The author requests a review of the owner. The next review on the host ends the request. */
    request: async () => {
      patch = {
        ...patch,
        ownRequest: { requestedReviewer: { login: 'owner' } },
        reviewEvents: {
          nodes: [
            {
              __typename: 'ReviewRequestedEvent',
              createdAt: new Date().toISOString(),
              actor: { login: 'mona' },
              requestedReviewer: { login: 'owner' },
            },
          ],
        },
      };
      await read();
    },
    /** Changes what each later read gives for the pull request itself. */
    change: async (next: Record<string, unknown>) => {
      patch = { ...patch, ...next };
      await read();
    },
    /** As `change`, but the daemon does not read it yet. */
    alter: (next: Record<string, unknown>) => {
      patch = { ...patch, ...next };
    },
    /** The author pushes `text` for the changed file, and the agent checks it out. */
    push: async (text: string) => {
      const headRefOid = world.push({ 'changed.txt': text });
      patch = { ...patch, headRefOid };
      await read();
      world.env.repo.git(world.session.cwd, 'checkout', '-q', '--detach', headRefOid);
      // The agent hears of a push only after a quiet time.
      world.setFollowing({ headAt: 0 });
      await read();
      return headRefOid;
    },
    /** Adds a GitHub review submitted by the owner outside sessionhub. */
    addAuthorReview: async (id: string, body: string) => {
      const at = new Date().toISOString();
      reviews.push({
        ...world.ownReview(id, 'COMMENTED', world.env.repo.head, at),
        body,
      } as (typeof reviews)[number]);
      await read();
    },
    /** Records an already-posted PR comment from `reviews.reply` on the fake host. */
    syncComment: async (id: string, body: string) => {
      wide.push(written(id, 'owner', body));
      await read();
    },
    /** Records an already-posted reply from `reviews.reply` on the fake host. */
    syncReply: async (threadId: string, id: string, body: string) => {
      talks.get(threadId)!.nodes.push(written(id, 'owner', body));
      await read();
    },
    /** Edits a reply in `threadId` on the fake host. */
    editReply: async (threadId: string, id: string, body: string) => {
      const node = talks.get(threadId)!.nodes.find((each) => each.id === id)!;
      node.body = body;
      node.lastEditedAt = new Date().toISOString();
      await read();
    },
    /** Adds an existing thread started by `login`, outside autoreview. */
    addThread: async (id: string, login: string, body: string, reviewId: string | null = null) => {
      talks.set(id, { nodes: [written(`${id}_0`, login, body)], resolvedBy: null, reviewId });
      await read();
    },
    concern: async (id: string) =>
      (await world.view()).concerns!.find((concern) => concern.id === id)!,
    points: () => record().following.points,
  };
}
