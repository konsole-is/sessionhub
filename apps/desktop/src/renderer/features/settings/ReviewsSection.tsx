import { useId } from 'react';
import {
  autoreviewLabel,
  CONCERNS_PLACEHOLDER,
  DEFAULT_AUTOREVIEW_INSTRUCTIONS,
  DEFAULT_FOLLOW_INSTRUCTIONS,
  DEFAULT_REMINDER,
  reminderText,
  reviewFollowMessage,
  reviewStartPrompt,
  type Config,
  type FollowUp,
  type OpenPoint,
  type ReviewPullRequest,
} from '@sessionhub/protocol';
import { CheckSetting, TextAreaSetting } from './fields.tsx';
import { SettingsGroup } from './SettingsGroup.tsx';
import type { SectionProps } from './SettingsView.tsx';
import styles from './Settings.module.css';

/** A pull request for the preview. */
const example: ReviewPullRequest = {
  slug: 'acme/widgets',
  number: 5,
  url: 'https://github.com/acme/widgets/pull/5',
  title: 'Export widgets',
  author: 'octocat',
  baseRefName: 'main',
  headRefName: 'feat/export-widgets',
  state: 'open',
  isOwn: false,
};

/** A message after an answer of the author, for the preview. */
const followExample: FollowUp = {
  message: 1,
  pullRequest: example,
  events: ['octocat answered in the thread PRRT_1 on src/export.ts:19.'],
  head: '3f9a2c1d5e6b7a8c9d0e1f2a3b4c5d6e7f8a9b0c',
  base: '8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b',
  newHead: false,
  sameChanges: false,
  concerns: [
    {
      id: 'PRRT_1',
      place: 'src/export.ts:19',
      state: 'not resolved',
      earlier: null,
      comments: [
        { author: 'you', body: 'What happens when the export has no widgets?' },
        { author: 'octocat', body: 'It writes an empty file now.' },
      ],
    },
  ],
  toRead: [],
  comments: [],
  reviewed: true,
  approved: null,
};

/** The same message while the agent called `agent` runs the review. */
const autoreviewExample = (agent: string): FollowUp => ({
  ...followExample,
  autoreview: { label: autoreviewLabel(agent), started: true, unsent: [] },
});

/** A concern that nobody answered, for the preview. */
const openExample: OpenPoint = {
  path: 'src/export.ts',
  from: 19,
  to: 19,
  words: 'What happens when the export has no widgets?',
  url: `${example.url}#discussion_r1`,
};

/** The Reviews tab of Settings: what a review session is told at its start and after Submit. */
export function ReviewsSection({
  config,
  save,
  errors,
  canAutoreview,
}: SectionProps & {
  /** Whether the daemon can let the agent run a review. */
  canAutoreview: boolean;
}) {
  const previewId = useId();
  const followId = useId();
  const autoreviewId = useId();
  const reminderId = useId();
  const saveFollow = (
    name: keyof Config['reviews']['follow'],
    patch: Partial<Config['reviews']['follow']>,
  ) =>
    save(`reviews.follow.${name}`, (current) => ({
      ...current,
      reviews: { ...current.reviews, follow: { ...current.reviews.follow, ...patch } },
    }));
  return (
    <>
      <SettingsGroup id="review-start">
        <TextAreaSetting
          label="Your instructions"
          hint="Added to the end of the first prompt of each new review. Leave it empty to add nothing. A review that already runs does not change."
          value={config.reviews.startInstructions}
          error={errors['reviews.startInstructions']}
          onSave={(startInstructions) =>
            save('reviews.startInstructions', (current) => ({
              ...current,
              reviews: { ...current.reviews, startInstructions },
            }))
          }
        >
          {(text) => (
            <>
              <span id={previewId} className={styles.label}>
                The first prompt of a review
              </span>
              <pre aria-labelledby={previewId} className={styles.preview}>
                {reviewStartPrompt(example, text)}
              </pre>
            </>
          )}
        </TextAreaSetting>
      </SettingsGroup>
      <SettingsGroup id="review-follow">
        <TextAreaSetting
          label="Your instructions after a review"
          hint="They say when a concern is settled, and when the agent must ask you. They end each message about a change of the pull request, from the next message on."
          value={config.reviews.follow.instructions}
          defaultValue={DEFAULT_FOLLOW_INSTRUCTIONS}
          error={errors['reviews.follow.instructions']}
          onSave={(instructions) => saveFollow('instructions', { instructions })}
        >
          {(text) => (
            <>
              <span id={followId} className={styles.label}>
                A message after an answer of the author
              </span>
              <pre aria-labelledby={followId} className={styles.preview}>
                {reviewFollowMessage(followExample, text)}
              </pre>
            </>
          )}
        </TextAreaSetting>
        <CheckSetting
          label="Approve when my concerns are settled"
          hint="The choice that Submit starts with. It changes when you submit with another choice. Each review keeps its own."
          checked={config.reviews.follow.approve}
          error={errors['reviews.follow.approve']}
          onSave={(approve) => saveFollow('approve', { approve })}
        />
        <CheckSetting
          label="Approve a new review if the agent finds nothing"
          hint="The choice that a new review starts with. The agent then goes through the whole pull request, and can approve before you review it."
          checked={config.reviews.follow.approveWithoutReview}
          error={errors['reviews.follow.approveWithoutReview']}
          onSave={(approveWithoutReview) =>
            saveFollow('approveWithoutReview', { approveWithoutReview })
          }
        />
        {canAutoreview && (
          <>
            <CheckSetting
              label="Let the agent run a new review"
              hint="The choice that a new review starts with. The agent comments on the pull request, follows the fixes and approves. Nobody reads its comments before the author does."
              checked={config.reviews.follow.autoreview}
              error={errors['reviews.follow.autoreview']}
              onSave={(autoreview) => saveFollow('autoreview', { autoreview })}
            />
            <TextAreaSetting
              label="Your instructions for autoreview"
              hint="They say what the agent comments on, when a concern is settled, and when it approves. While the agent runs a review, they end each message in place of your instructions after a review."
              value={config.reviews.follow.autoreviewInstructions}
              defaultValue={DEFAULT_AUTOREVIEW_INSTRUCTIONS}
              error={errors['reviews.follow.autoreviewInstructions']}
              onSave={(autoreviewInstructions) =>
                saveFollow('autoreviewInstructions', { autoreviewInstructions })
              }
            >
              {(text) => (
                <>
                  <span id={autoreviewId} className={styles.label}>
                    A message while the agent runs the review
                  </span>
                  <pre aria-labelledby={autoreviewId} className={styles.preview}>
                    {reviewFollowMessage(autoreviewExample(config.defaultAgent), text)}
                  </pre>
                </>
              )}
            </TextAreaSetting>
          </>
        )}
        <CheckSetting
          label="Remind the author when they ask too early"
          hint="The choice that Submit starts with. The author gets one reminder when they request your review again and did nothing about some of your concerns. It changes when you submit with another choice."
          checked={config.reviews.follow.remind}
          error={errors['reviews.follow.remind']}
          onSave={(remind) => saveFollow('remind', { remind })}
        />
        <TextAreaSetting
          label="The reminder"
          hint={`sessionhub posts it as your comment on the pull request, with the list of concerns in place of ${CONCERNS_PLACEHOLDER}.`}
          value={config.reviews.follow.reminder}
          defaultValue={DEFAULT_REMINDER}
          error={errors['reviews.follow.reminder']}
          onSave={(reminder) => saveFollow('reminder', { reminder })}
        >
          {(text) => (
            <>
              <span id={reminderId} className={styles.label}>
                A reminder with one concern
              </span>
              <pre aria-labelledby={reminderId} className={styles.preview}>
                {reminderText(text, [openExample])}
              </pre>
            </>
          )}
        </TextAreaSetting>
      </SettingsGroup>
    </>
  );
}
