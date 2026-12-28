import { useState, type ComponentProps, type ReactNode } from 'react';
import { ErrorText } from '../../components/ErrorText.tsx';
import { Icon } from '../../components/Icon.tsx';
import conversation from '../git/Conversation.module.css';
import styles from './Concerns.module.css';

/** An entry of the Reviews tab as the Git tab shows one: a row that opens in place. */
export function ReviewRow({
  label,
  icon,
  kind,
  text,
  clamped = false,
  meta,
  status,
  needsYou = false,
  action,
  buttons,
  error = null,
  open,
  onOpen,
  children,
}: {
  label: string;
  icon: ComponentProps<typeof Icon>['name'];
  kind: string;
  /** What the closed row says. */
  text: string;
  /** Whether a long text ends after a few lines. */
  clamped?: boolean;
  meta: ReactNode;
  /** What the header says while the row is open. */
  status: ReactNode;
  needsYou?: boolean;
  /** The word at the end of the closed row. */
  action: ReactNode;
  buttons?: ReactNode;
  error?: string | null;
  open: boolean;
  onOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  // Closed after it was open, the row keeps the texts in its fields.
  const [shown, setShown] = useState(open);
  if (open && !shown) setShown(true);
  return (
    <article
      data-tone={needsYou ? 'wait' : 'plain'}
      aria-label={label}
      data-part
      data-part-self
      tabIndex={-1}
    >
      <div className={open ? conversation.threadHeader : undefined}>
        <button
          type="button"
          className={conversation.row}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          <span className={conversation.kind}>
            <Icon name={icon} size={15} />
            {kind}
          </span>
          {open ? (
            <span className={conversation.threadStatus}>{status}</span>
          ) : (
            <>
              <span className={conversation.subject}>
                <span className={clamped ? styles.clamped : styles.wrap}>{text}</span>
                <small>{meta}</small>
              </span>
              <span className={conversation.action}>{action}</span>
            </>
          )}
          <Icon name={open ? 'up' : 'chevron'} size={14} />
        </button>
        {open && buttons && <div className={conversation.decisions}>{buttons}</div>}
      </div>
      <ErrorText error={error} />
      {shown && (
        <div className={conversation.detail} hidden={!open}>
          {children}
        </div>
      )}
    </article>
  );
}
