import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef } from 'react';
import { ClampedMarkdown } from './ClampedMarkdown.tsx';
import { Phases } from './Phases.tsx';
import styles from './Overview.module.css';

const long = [
  'The session set out to make restores retry after a timeout, because a single slow disk ended the whole restore.',
  '',
  'It found that the restore gave up after the first timeout and added a retry with backoff:',
  '',
  '- three attempts, each one after a longer wait',
  '- a log line for each retry, so the owner sees the slow disk',
  '- a limit that stops the retries when the restore is cancelled',
  '',
  '```',
  'restore --retries 3 --backoff 2s',
  '```',
  '',
  'The tests cover the retry limits and the cancel. What is left: the docs describe the retries, and the owner approves the pull request before the release.',
  '',
  'The session also measured a restore of the largest backup: it took 14 minutes with two retries, against 11 minutes before, which the owner accepted in the review of the plan.',
].join('\n');

/** The Overview column at the height of the story frame, with the phases under the summary. */
function Column({ text }: { text: string }) {
  const phases = useRef<HTMLElement>(null);
  return (
    <div className={styles.main} style={{ height: '100vh', boxSizing: 'border-box' }}>
      <section className={styles.card} aria-label="Summary">
        <h2 className={styles.heading}>Summary</h2>
        <ClampedMarkdown key={text} className={styles.summary} text={text} reserve={phases} />
      </section>
      <section ref={phases} className={styles.card} aria-label="Phases">
        <h2 className={styles.heading}>Phases</h2>
        <Phases
          phases={[
            { title: 'Find why restores fail', state: 'done' },
            { title: 'Retry failed restores', state: 'doing' },
            { title: 'Owner approves the pull request', state: 'waiting' },
          ]}
          links={{ artifacts: [], states: new Map() }}
        />
      </section>
    </div>
  );
}

const meta = {
  title: 'Overview/Clamped summary',
  component: Column,
  args: { text: long },
} satisfies Meta<typeof Column>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A summary taller than the column: it stops above the first phase, with Show more. */
export const Long: Story = {};

/** A summary that fits: no control. */
export const Short: Story = {
  args: {
    text: 'Added a retry with backoff to restores. The owner approves the pull request next.',
  },
};
