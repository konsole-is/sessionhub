import { useId, type ReactNode } from 'react';
import { Icon } from '../Icon.tsx';
import styles from './ReplySides.module.css';

/** Who reads a message: only the agent, or everyone on the code host. */
export type ReplySide = 'private' | 'public';

const sides = ['private', 'public'] as const;

/** The choice between a private message to the agent and a public one, over the field for it. */
export function ReplySides({
  agent,
  hostName,
  side,
  onSide,
  notice = '',
  className,
  panelClassName,
  children,
}: {
  agent: string;
  hostName: string;
  side: ReplySide;
  onSide: (side: ReplySide) => void;
  /** What happened on the private side while the public one shows. */
  notice?: string;
  className?: string | undefined;
  panelClassName?: string | undefined;
  /** The panel. To keep the text of a side, hide its field instead of leaving it out. */
  children: ReactNode;
}) {
  const id = useId();
  return (
    <>
      <div
        className={className ? `${styles.tabs} ${className}` : styles.tabs}
        role="tablist"
        aria-label="Reply destination"
      >
        {sides.map((each) => (
          <button
            key={each}
            type="button"
            role="tab"
            id={id + each}
            aria-selected={side === each}
            aria-controls={`${id}panel`}
            tabIndex={side === each ? 0 : -1}
            onClick={() => onSide(each)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const other = side === 'private' ? 'public' : 'private';
              const next =
                event.key === 'Home' ? 'private' : event.key === 'End' ? 'public' : other;
              onSide(next);
              document.getElementById(id + next)?.focus();
            }}
          >
            <Icon name={each === 'private' ? 'comment' : 'github'} size={14} />
            {each === 'private' ? `${agent} · Private` : `${hostName} · Public`}
            {each === 'private' && (
              <span className={styles.notice} role="status">
                {notice}
              </span>
            )}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}panel`} aria-labelledby={id + side} className={panelClassName}>
        {children}
      </div>
    </>
  );
}
