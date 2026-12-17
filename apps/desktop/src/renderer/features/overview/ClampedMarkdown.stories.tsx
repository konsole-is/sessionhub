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

/** A summary of a long session, taller than any window. */
const veryLong = [
  long,
  '',
  '## Second round',
  '',
  'After the first review, the owner asked for the retries to show in the session log and for a setting that turns them off.',
  '',
  '1. The session log shows each retry with the disk, the wait and the attempt number.',
  '2. A new setting `restore.retries` takes 0 to 10, and 0 turns the retries off.',
  '3. The restore page shows "Retrying (2 of 3)" while it waits.',
  '4. A cancel during a wait stops the restore at once, not after the wait.',
  '',
  '```',
  'restore --retries 0            # no retries, as before',
  'restore --retries 5 --backoff 1s',
  '```',
  '',
  'The session ran the restore of the largest backup again with a disk that it slowed down on purpose. The restore finished after three retries, and the log showed each one.',
  '',
  '## Third round',
  '',
  'The owner found that a retry after a full disk only waits and fails again. The session made a full disk end the restore at once, with a message that names the disk and the free space it needs.',
  '',
  '- a full disk is no longer retried',
  '- a disk that does not answer is retried, as before',
  '- the message for a full disk says how much space to free',
  '',
  'What is left: the docs describe the setting and the full-disk message, the owner approves the pull request, and the release notes name the new setting.',
  '',
  'The session also opened an issue for retries of uploads, which fail in the same way but sit in another part of the code.',
  '',
  '## Measurements',
  '',
  '| Backup | Size | Before | With retries |',
  '| --- | --- | --- | --- |',
  '| docs | 2 GB | 1 min | 1 min |',
  '| photos | 140 GB | 11 min | 14 min |',
  '| mail | 38 GB | 4 min | 4 min |',
  '| builds | 610 GB | failed | 52 min |',
  '',
  '## Review notes',
  '',
  ...Array.from(
    { length: 12 },
    (_, index) => `- Note ${index + 1}: the owner checked a restore and the log showed each retry.`,
  ),
  '',
  '## Log of the last restore',
  '',
  '```',
  ...Array.from(
    { length: 16 },
    (_, index) =>
      `12:0${index % 10}:1${index % 6} restore builds: chunk ${index + 1} of 16 written`,
  ),
  '```',
  '',
  'The restore finished. The owner reads the pull request next.',
].join('\n');

/**
 * The Overview column with the phases under the summary. It is as tall as the story frame,
 * or `height` pixels tall when given, to show a small window.
 */
function Column({ text, height }: { text: string; height?: number }) {
  const phases = useRef<HTMLElement>(null);
  return (
    <div className={styles.main} style={{ height: height ?? '100vh', boxSizing: 'border-box' }}>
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
  args: { text: veryLong },
} satisfies Meta<typeof Column>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A summary taller than the column: it stops above the first phase, with Show more. */
export const Long: Story = {};

/** A window only 360 pixels tall: a few lines of the summary show above the first phase. */
export const SmallWindow: Story = { args: { text: long, height: 360 } };

/** A summary that fits: no control. */
export const Short: Story = {
  args: {
    text: 'Added a retry with backoff to restores. The owner approves the pull request next.',
  },
};
