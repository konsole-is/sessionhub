import { useRef, useState, type KeyboardEvent } from 'react';
import type { HostItem } from '@sessionhub/protocol';
import { useGit } from '../../api/queries.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { WidthResizer, useStoredWidth, type WidthBounds } from '../../components/WidthResizer.tsx';
import { GitItem } from './GitItem.tsx';
import type { GitTarget } from './target.ts';
import {
  filterItems,
  filterLabels,
  gitFilters,
  hostProblem,
  itemState,
  stateLabels,
  step,
  type GitFilter,
} from './git.ts';
import styles from './Git.module.css';

const LIST_WIDTH: WidthBounds = { min: 260, max: 560, default: 320 };

/** Remembers the width of the item list for the next time the view opens. */
const LIST_WIDTH_KEY = 'sessionhub.gitListWidth';

/**
 * The pull requests and issues of a session and its child sessions: a list with filters on
 * the left, and the selected item on the right.
 */
export function GitView({
  sessionId,
  onOpenInChanges,
  target = null,
}: {
  sessionId: string;
  /** An entry to open, such as the entry of a clicked notification. */
  target?: GitTarget | null;
  /** Shows a review thread on code in the Changes tab. */
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const { data: view, error } = useGit(sessionId);
  const [filter, setFilter] = useState<GitFilter>('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [targeted, setTargeted] = useState<number | null>(null);
  const items = view?.items ?? [];
  // A target by URL waits for the items, which give its key.
  const targetKey = target?.key ?? items.find((item) => item.url === target?.url)?.key;
  if (target && targetKey && target.nonce !== targeted) {
    setTargeted(target.nonce);
    setFilter('all');
    setSelectedKey(targetKey);
  }
  const [width, setWidth] = useStoredWidth(LIST_WIDTH_KEY, LIST_WIDTH);
  const rows = useRef<HTMLUListElement>(null);
  const filterRow = useRef<HTMLDivElement>(null);

  const shown = filterItems(items, filter);
  const selected = items.find((item) => item.key === selectedKey) ?? shown[0] ?? null;
  // The row that Tab reaches: the selected one, else the first, when a filter hides it.
  const focusIndex = Math.max(
    0,
    shown.findIndex((item) => item.key === selected?.key),
  );
  const problem = view ? hostProblem(view.hosts) : null;

  const focusRow = (index: number) =>
    rows.current?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus();
  const onRowKey = (event: KeyboardEvent, index: number) => {
    const next = step(event.key, index, shown.length, 'ArrowUp', 'ArrowDown');
    if (next === null) return;
    event.preventDefault();
    setSelectedKey(shown[next]!.key);
    focusRow(next);
  };
  const onFilterKey = (event: KeyboardEvent, index: number) => {
    const next = step(event.key, index, gitFilters.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    setFilter(gitFilters[next]!);
    filterRow.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  const openItem = (key: string) => {
    setFilter('all');
    setSelectedKey(key);
  };

  return (
    <div
      className={styles.layout}
      style={{ gridTemplateColumns: `${width}px auto minmax(0, 1fr)` }}
    >
      <nav className={styles.list} aria-label="Pull requests and issues">
        <div ref={filterRow} className={styles.filters} role="radiogroup" aria-label="Show">
          {gitFilters.map((item, index) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={filter === item}
              tabIndex={filter === item ? 0 : -1}
              onClick={() => setFilter(item)}
              onKeyDown={(event) => onFilterKey(event, index)}
            >
              {filterLabels[item]}
            </button>
          ))}
        </div>
        {problem && <p className={styles.problem}>{problem}</p>}
        <ErrorText error={error?.message ?? null} />
        {shown.length === 0 ? (
          <p className={styles.empty}>
            {items.length === 0
              ? 'The pull requests and issues of the session appear here.'
              : 'Nothing here for this filter.'}
          </p>
        ) : (
          <ul ref={rows} className={styles.rows}>
            {shown.map((item, index) => (
              <li key={item.key}>
                <ItemRow
                  item={item}
                  current={item.key === selected?.key}
                  focusable={index === focusIndex}
                  onSelect={() => setSelectedKey(item.key)}
                  onKeyDown={(event) => onRowKey(event, index)}
                />
              </li>
            ))}
          </ul>
        )}
      </nav>
      <WidthResizer label="Item list width" width={width} bounds={LIST_WIDTH} onWidth={setWidth} />
      <div className={styles.main} tabIndex={-1} data-main-scroller>
        {selected ? (
          <GitItem
            key={selected.key}
            item={selected}
            items={items}
            sessionId={sessionId}
            threads={view?.threads ?? []}
            onOpenItem={openItem}
            target={target && targetKey === selected.key ? target : null}
            {...(onOpenInChanges ? { onOpenInChanges } : {})}
          />
        ) : (
          <p className={styles.empty}>Select a pull request or an issue.</p>
        )}
      </div>
    </div>
  );
}

function ItemRow({
  item,
  current,
  focusable,
  onSelect,
  onKeyDown,
}: {
  item: HostItem;
  current: boolean;
  focusable: boolean;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}) {
  const state = itemState(item);
  const waiting = item.waiting.length;
  const fixed = item.autoFixed.length;
  return (
    <button
      type="button"
      className={styles.row}
      aria-current={current}
      tabIndex={focusable ? 0 : -1}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <span className={styles.state} data-state={state} title={stateLabels[state]}>
        {item.kind === 'pr' ? 'PR' : 'Issue'}
      </span>
      <span className={styles.number}>#{item.number}</span>
      <span className={styles.title}>{item.title || item.url}</span>
      {waiting > 0 && (
        <span className={styles.waitCount} aria-label={`${waiting} wait for you`}>
          {waiting}
        </span>
      )}
      {fixed > 0 && (
        <span className={styles.fixedCount} aria-label={`${fixed} Auto-fixed`}>
          ✓{fixed}
        </span>
      )}
    </button>
  );
}
