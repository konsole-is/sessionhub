import type {
  Briefing as BriefingData,
  BriefingLines,
  BriefingPoint,
  BriefingSource,
} from '@sessionhub/protocol';
import { bridge } from '../../api/bridge.ts';
import { Markdown } from './Markdown.tsx';
import styles from './Briefing.module.css';

interface BriefingProps {
  briefing: BriefingData;
  /** Opens the changed lines of a point in the review. */
  onOpenLines?: ((lines: BriefingLines) => void) | undefined;
}

/** A section as the briefing shows it: prose, points, or both. */
interface Section {
  title: string;
  text: string | null;
  points?: BriefingPoint[];
  /** What the section says when it has neither text nor points. */
  empty: string;
  sources: BriefingSource[];
}

const notStated = 'Not stated in the pull request or its issues.';

/** The sections of `briefing`, in reading order. */
function sectionsOf(briefing: BriefingData): Section[] {
  return [
    { title: 'Background', ...briefing.background, empty: notStated },
    { title: 'The bigger picture', ...briefing.biggerPicture, empty: notStated },
    { title: 'Intent', ...briefing.intent, empty: notStated },
    { title: 'How it works', ...briefing.howItWorks, empty: notStated },
    {
      title: 'Consequences',
      text: null,
      ...briefing.consequences,
      empty: 'The review session found none.',
    },
    {
      title: 'Open questions',
      text: null,
      ...briefing.openQuestions,
      empty: 'The review session found none.',
    },
  ];
}

function Sources({ sources }: { sources: BriefingSource[] }) {
  if (sources.length === 0) return null;
  return (
    <p className={styles.sources}>
      <span>From</span>
      {sources.map((source) =>
        source.url ? (
          <a
            key={source.label}
            className={styles.source}
            href={source.url}
            onClick={(event) => {
              // The app's window never navigates: a link opens in the browser.
              event.preventDefault();
              void bridge().openUrl(source.url!);
            }}
          >
            {source.label}
          </a>
        ) : (
          <span key={source.label} className={styles.source}>
            {source.label}
          </span>
        ),
      )}
    </p>
  );
}

function linesLabel({ path, fromLine, line }: BriefingLines): string {
  return fromLine === undefined ? `${path}, line ${line}` : `${path}, lines ${fromLine}-${line}`;
}

function Points({
  points,
  onOpenLines,
}: {
  points: BriefingPoint[];
  onOpenLines?: ((lines: BriefingLines) => void) | undefined;
}) {
  return (
    <ul className={styles.points}>
      {points.map((point) => (
        <li key={point.text}>
          <span>{point.text}</span>
          {point.lines && onOpenLines && (
            <button
              type="button"
              className={styles.lines}
              title={linesLabel(point.lines)}
              onClick={() => onOpenLines(point.lines!)}
            >
              Show the change
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The picture of a pull request that a reviewer needs before the code: each section leads into
 * the next, from the system that it changes to what it intends, what follows from it, and what
 * is still open.
 */
export function Briefing({ briefing, onOpenLines }: BriefingProps) {
  return (
    <section aria-label="Briefing">
      <h2 className={styles.heading}>Before you read the code</h2>
      <ol className={styles.path}>
        {sectionsOf(briefing).map((section, index) => {
          const points = section.points ?? [];
          return (
            <li key={section.title} className={styles.step}>
              <span className={styles.marker} aria-hidden>
                {index + 1}
              </span>
              <div className={styles.content}>
                <h3 className={styles.title}>{section.title}</h3>
                {section.text === null && points.length === 0 ? (
                  <p className={styles.unknown}>{section.empty}</p>
                ) : (
                  section.text !== null && <Markdown className={styles.text} text={section.text} />
                )}
                {points.length > 0 && <Points points={points} onOpenLines={onOpenLines} />}
                <Sources sources={section.sources} />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
