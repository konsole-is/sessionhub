import { reminderText, withAutoreviewLabel } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  answered,
  AutomaticReviewer,
  withoutOpen,
  type AutomaticReviewDeps,
  type Outgoing,
} from './automatic-review.ts';
import { isAutoreview } from './following.ts';
import { dueReminder } from './reminder.ts';

/** Reminds the author of the open concerns when they request a review of the owner too early. */
export class ReviewReminder extends AutomaticReviewer {
  protected readonly what = 'reminder';
  private readonly template: () => string;

  /** `template` gives the text of the owner, as `reminderText` takes it. */
  constructor(deps: AutomaticReviewDeps, template: () => string) {
    super(deps);
    this.template = template;
  }

  protected due(review: ReviewRecord): Outgoing | null {
    const { reviews, store } = this.deps;
    const reminder = dueReminder(review, reviews.momentOf(review.sessionId));
    if (!reminder || reviews.sendsRound(review)) return null;
    const { requestAt, concerns } = reminder;
    const { at: assessedAt } = review.following.assessment!;
    const text = reminderText(this.template(), concerns);
    const { agent } = store.getSession(review.sessionId)!;
    const body = isAutoreview(review.following) ? withAutoreviewLabel(agent, text) : text;
    return {
      event: 'comment',
      state: 'commented',
      body,
      allowedBy: ({ reviewRequested }) => reviewRequested,
      start: ({ reminders }, kept) => ({
        reminders: [...reminders, { ...kept, body, requestAt, assessedAt }],
      }),
      sent: ({ reminders }, reviewId) => ({
        reminders: answered(reminders, reviewId),
        reminderRefused: null,
      }),
      refused: ({ reminders, reminderRefused: before }, error) => ({
        reminders: withoutOpen(reminders),
        ...(error === null
          ? {}
          : {
              reminderRefused: {
                requestAt,
                tries: before?.requestAt === requestAt ? before.tries + 1 : 1,
              },
            }),
      }),
    };
  }
}
