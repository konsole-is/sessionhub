import type { ReviewView } from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { plural } from '../../components/format.ts';
import styles from './ReviewView.module.css';

/** The pull request of the review, its branches and the size of the change. */
export function ReviewHeader({ view }: { view: ReviewView }) {
  const pr = view.pullRequest;
  return (
    <section className={styles.header} aria-label="Review">
      <div className={styles.title}>
        <h2>
          Review{' '}
          <a
            href={pr.url}
            onClick={(click) => {
              click.preventDefault();
              void bridge().openUrl(pr.url);
            }}
          >
            #{pr.number}
          </a>{' '}
          {pr.title}
        </h2>
        <p className={styles.muted}>
          {pr.author} · {pr.slug} · {pr.headRefName} into {pr.baseRefName} ·{' '}
          <code title={view.head}>{view.head.slice(0, 7)}</code> ·{' '}
          {plural(view.workspace.changes.length, 'change')} ·{' '}
          {plural(view.workspace.diff.length, 'file')}
        </p>
      </div>
    </section>
  );
}
