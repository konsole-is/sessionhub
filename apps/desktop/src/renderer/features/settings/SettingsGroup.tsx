import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { matches, SearchContext, useSettingsSearch } from './search.ts';
import { findGroup, type GroupId } from './tabs.ts';
import styles from './Settings.module.css';

/**
 * One titled group of a Settings tab, with the title and description that `settingsTabs` gives
 * it. `description` takes the place of that description, for one that changes with the
 * settings. A search also finds the group by `names`, which only a group with words can have.
 * Without `card`, the children show without the frame, for an editor that draws its own.
 *
 * During a search, the group shows whole when its title, its description, its words or the
 * label of its tab match. Otherwise it shows only its matching settings, and it hides when none
 * match. A group with words shows whole or not at all, and carries `data-words` so that the page
 * counts it as one match.
 */
export function SettingsGroup({
  id,
  description,
  names = [],
  card = true,
  children,
}: {
  id: GroupId;
  description?: ReactNode;
  names?: readonly string[];
  card?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const element = useRef<HTMLElement>(null);
  const { tab, group } = findGroup(id);
  const text = description ?? group.description;
  const { query } = useSettingsSearch();
  const searching = query.trim() !== '';
  const whole = searching && matches(query, group.title, text, tab.label, group.words ?? [], names);
  const [empty, setEmpty] = useState(false);
  useLayoutEffect(() => {
    if (!searching || whole || group.words) return;
    setEmpty(!element.current?.querySelector('[data-setting]:not([hidden])'));
    // The settings of a group can change during a search.
  }, [query, searching, whole, group.words, children]);
  const hidden = searching && !whole && (group.words !== undefined || empty);
  return (
    <section
      ref={element}
      id={`settings-${id}`}
      aria-labelledby={titleId}
      className={styles.group}
      hidden={hidden}
      data-words={group.words ? '' : undefined}
    >
      <div className={styles.groupHead}>
        <h3 id={titleId} className={styles.groupTitle}>
          {group.title}
        </h3>
        {text && <p className={styles.hint}>{text}</p>}
      </div>
      <SearchContext.Provider value={{ query, whole }}>
        {card ? <div className={styles.card}>{children}</div> : children}
      </SearchContext.Provider>
    </section>
  );
}
