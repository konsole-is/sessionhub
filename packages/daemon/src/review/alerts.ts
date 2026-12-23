import type {
  Config,
  GitAlert,
  IssueDetail,
  PullRequestDetail,
  WaitingEntry,
} from '@sessionhub/protocol';
import type { Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';
import type { ReviewService } from './review-service.ts';

/** The id under which an alert about `entry` is recorded. A new question is a new alert. */
export function alertId(entry: WaitingEntry): string {
  if (entry.question !== undefined)
    return `question:${entry.threadId ?? entry.id}:${entry.askedAt ?? 0}`;
  return `entry:${entry.kind}:${entry.id}`;
}

/**
 * The entries of an item that alert the owner now: with auto-fix off each waiting entry, with
 * auto-fix on only those with a question of the session. None whose alert was sent.
 */
export function alertsDue(
  entries: WaitingEntry[],
  sent: ReadonlySet<string>,
  autoFix: boolean,
): WaitingEntry[] {
  return entries.filter(
    (entry) => (!autoFix || entry.question !== undefined) && !sent.has(alertId(entry)),
  );
}

function destination({ kind, id, threadId, askedAt }: WaitingEntry): GitAlert['entry'] {
  return { kind, id, threadId, ...(askedAt === undefined ? {} : { askedAt }) };
}

/** The first line of `text`, at most 120 characters. */
export function firstLine(text: string): string {
  const line = text.trim().split('\n')[0] ?? '';
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

/**
 * The title and the text of one notification about the entries `due` of the item named `label`,
 * such as "acme/widgets #5". One entry gets its own words; more get a count.
 */
export function alertText(
  label: string,
  detail: PullRequestDetail | IssueDetail,
  due: WaitingEntry[],
): { title: string; body: string } {
  const [entry] = due;
  if (!entry) return { title: label, body: '' };
  if (due.length > 1) {
    const questions = due.filter((other) => other.question !== undefined).length;
    return {
      title: `${label}: ${due.length} new entries wait for you`,
      body: questions > 0 ? `${questions} with a question of the session.` : 'In the Git tab.',
    };
  }
  if (entry.question !== undefined)
    return { title: `${label}: the session asks you`, body: firstLine(entry.question) };
  if (entry.kind === 'conflict')
    return { title: `${label}: merge conflicts`, body: 'The branch conflicts with its base.' };
  const who = entry.author?.login ?? 'Someone';
  if (entry.kind === 'comment') {
    const comment = detail.comments.find((c) => c.id === entry.id);
    return { title: `${label}: ${who} commented`, body: firstLine(comment?.body ?? '') };
  }
  if (entry.kind === 'review' && 'reviews' in detail) {
    const review = detail.reviews.find((r) => r.id === entry.id);
    return { title: `${label}: ${who} reviewed`, body: firstLine(review?.body ?? '') };
  }
  const thread =
    'threads' in detail ? detail.threads.find((t) => t.id === entry.threadId) : undefined;
  const comment = thread?.comments.find((c) => c.id === entry.id);
  return {
    title: `${label}: ${who} wrote on ${thread?.path ?? 'a review thread'}`,
    body: firstLine(comment?.body ?? ''),
  };
}

export interface AlertsOptions {
  store: Store;
  reviews: ReviewService;
  notifier: Notifier;
  config: () => Config;
  /** Hands an alert to the connected apps. */
  send: (alert: GitAlert) => void;
}

/**
 * Tells the apps about review feedback that waits for the owner, once per entry, as desktop
 * notifications. What waits when notifications are turned on, or when the daemon first runs
 * with them on, alerts nothing. An alert that no app hears is not sent again.
 */
export class Alerts {
  private readonly options: AlertsOptions;
  private scheduled = false;

  constructor(options: AlertsOptions) {
    this.options = options;
  }

  /** Starts to watch the Git data of the daemon. */
  start(): void {
    this.options.notifier.on('changed', ({ topic }) => {
      if (topic === 'git' || topic === 'sessions') this.schedule();
    });
    this.schedule();
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      try {
        this.run();
      } catch (error) {
        process.stderr.write(`review alerts failed: ${(error as Error).message}\n`);
      }
    });
  }

  /** Sends the alerts that are due now, one per item. */
  run(): void {
    const { store, reviews, config, send } = this.options;
    const settings = config().reviews;
    const recorded = store.value('alerts') === 'on';
    if (!settings.notifications.enabled) {
      if (recorded) store.setValue('alerts', null);
      return;
    }
    if (!reviews.readOnce()) return;
    const sent = store.hostAlerts();
    const at = Date.now();
    for (const item of reviews.ownedWaiting()) {
      const prior = sent.get(item.key) ?? new Set<string>();
      const due = alertsDue(item.entries, prior, settings.autoFix).filter((entry) => {
        if (!entry.threadId || entry.question === undefined || !('threads' in item.detail))
          return true;
        // Older daemons recorded a question under the last reply id.
        const thread = item.detail.threads.find((t) => t.id === entry.threadId);
        return !thread?.comments.some((c) => prior.has(`question:${c.id}:${entry.askedAt}`));
      });
      if (due.length === 0) continue;
      store.addHostAlerts(item.key, due.map(alertId), at);
      if (!recorded) continue;
      const entry = due.find((other) => other.question !== undefined) ?? due[0]!;
      send({
        sessionId: item.sessionId,
        key: item.key,
        entry: destination(entry),
        ...(due.length > 1
          ? {
              entries: due.map((other) => ({
                ...destination(other),
                ...(other.question === undefined ? {} : { question: firstLine(other.question) }),
              })),
            }
          : {}),
        ...alertText(item.label, item.detail, due),
      });
    }
    if (!recorded) store.setValue('alerts', 'on');
  }
}
