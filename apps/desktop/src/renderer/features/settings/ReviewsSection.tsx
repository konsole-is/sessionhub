import { useId } from 'react';
import {
  DEFAULT_FOLLOW_INSTRUCTIONS,
  reviewFollowMessage,
  reviewStartPrompt,
  type FollowUp,
  type ReviewPullRequest,
} from '@sessionhub/protocol';
import { TextAreaSetting } from './fields.tsx';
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
};

/** The Reviews tab of Settings: what a review session is told at its start and after Submit. */
export function ReviewsSection({ config, save, errors }: SectionProps) {
  const previewId = useId();
  const followId = useId();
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
          onSave={(instructions) =>
            save('reviews.follow.instructions', (current) => ({
              ...current,
              reviews: { ...current.reviews, follow: { ...current.reviews.follow, instructions } },
            }))
          }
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
      </SettingsGroup>
    </>
  );
}
