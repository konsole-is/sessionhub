import { reminderText } from '@sessionhub/protocol';
import type { ReviewRecord } from '../store/store.ts';
import {
  answered,
  AutomaticReviewer,
  withoutOpen,
  type AutomaticReviewDeps,
  type Outgoing,
} from './automatic-review.ts';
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
    const reminder = dueReminder(review, this.deps.reviews.momentOf(review.sessionId));
    if (!reminder) return null;
    const { requestAt, concerns } = reminder;
    const { at: assessedAt } = review.following.assessment!;
    const body = reminderText(this.template(), concerns);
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
