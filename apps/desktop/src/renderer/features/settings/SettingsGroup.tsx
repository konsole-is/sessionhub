import { useId, type ReactNode } from 'react';
import { findGroup, type GroupId } from './tabs.ts';
import styles from './Settings.module.css';

/**
 * One titled group of a Settings tab, with the title and description that `settingsTabs` gives
 * it. `description` takes the place of that description, for one that changes with the
 * settings. Without `card`, the children show without the frame, for an editor that draws its
 * own.
 */
export function SettingsGroup({
  id,
  description,
  card = true,
  children,
}: {
  id: GroupId;
  description?: ReactNode;
  card?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const { group } = findGroup(id);
  const text = description ?? group.description;
  return (
    <section id={`settings-${id}`} aria-labelledby={titleId} className={styles.group}>
      <div className={styles.groupHead}>
        <h3 id={titleId} className={styles.groupTitle}>
          {group.title}
        </h3>
        {text && <p className={styles.hint}>{text}</p>}
      </div>
      {card ? <div className={styles.card}>{children}</div> : children}
    </section>
  );
}
