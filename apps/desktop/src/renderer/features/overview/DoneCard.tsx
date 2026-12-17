import type { Session } from '@sessionhub/protocol';
import { isDone } from '../../components/sessionState.ts';
import { LinkLabel, type PhaseLinkContext } from './Phases.tsx';
import styles from './DoneCard.module.css';

/**
 * The report of a session whose agent said that the work is done: each item that was asked
 * for with what was delivered, each item that was left out with why, and the summary.
 */
export function DoneCard({ session, links }: { session: Session; links: PhaseLinkContext }) {
  const report = session.done;
  if (!report || !isDone(session)) return null;
  return (
    <section className={styles.done} aria-label="Done">
      <h2 className={styles.heading}>Done</h2>
      <p className={styles.summary}>{report.summary}</p>
      {report.delivered.length > 0 && (
        <>
          <h3 className={styles.subheading}>Delivered</h3>
          <ul className={styles.items}>
            {report.delivered.map((entry, index) => (
              <li key={index}>
                <span className={styles.item}>{entry.item}</span>
                <span className={styles.detail}>{entry.delivered}</span>
                {(entry.links ?? []).map((link, linkIndex) => (
                  <LinkLabel key={linkIndex} link={link} context={links} />
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {report.leftOut.length > 0 && (
        <>
          <h3 className={styles.subheading}>Left out</h3>
          <ul className={styles.items}>
            {report.leftOut.map((entry, index) => (
              <li key={index}>
                <span className={styles.item}>{entry.item}</span>
                <span className={styles.detail}>{entry.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
