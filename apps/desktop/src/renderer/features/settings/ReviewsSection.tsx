import { useId } from 'react';
import { reviewStartPrompt, type ReviewPullRequest } from '@sessionhub/protocol';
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

/** The Reviews tab of Settings: what a review session is told when it starts. */
export function ReviewsSection({ config, save, errors }: SectionProps) {
  const previewId = useId();
  return (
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
  );
}
