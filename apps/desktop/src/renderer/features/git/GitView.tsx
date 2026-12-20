import { useNavigationDetail } from '../../navigation.ts';
import { useRef, useState, type KeyboardEvent } from 'react';
import type { HostItem } from '@sessionhub/protocol';
import { useGit, useSessions } from '../../api/queries.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { FilterMenu, type FilterOption } from '../../components/FilterMenu.tsx';
import { WidthResizer, useStoredWidth, type WidthBounds } from '../../components/WidthResizer.tsx';
import { GitItem } from './GitItem.tsx';
import type { ConversationFilter } from './conversation.ts';
import { conversationEntryId, type GitTarget } from './target.ts';
import { useParts } from '../../keys/useParts.ts';
import {
  filterItems,
  filterLabels,
  gitFilters,
  hostProblem,
  itemState,
  itemTabs,
  sessionGroups,
  sourceSession,
  stateLabels,
  step,
  type GitFilter,
  type ItemTab,
} from './git.ts';
import { CountBadge } from './CountBadge.tsx';
import styles from './Git.module.css';

const LIST_WIDTH: WidthBounds = { min: 260, max: 560, default: 320 };

/** Remembers the width of the item list for the next time the view opens. */
const LIST_WIDTH_KEY = 'sessionhub.gitListWidth';

/**
 * The pull requests and issues of a session and its child sessions: a list with filters on
 * the left, and the selected item on the right. While an item belongs to another session,
 * the list is grouped by session, a Session menu narrows it to one session, and the selected
 * item names its session.
 */
export function GitView({
  sessionId,
  onOpenInChanges,
  onShowSession,
  target = null,
}: {
  sessionId: string;
  /** Opens the session that an item comes from. */
  onShowSession?: (sessionId: string) => void;
  /** An entry to open, such as the entry of a clicked notification. */
  target?: GitTarget | null;
  /** Shows a review thread on code in the Changes tab. */
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}) {
  const { data: view, error, isFetching } = useGit(sessionId);
  const { data: sessions } = useSessions();
  const [filter, setFilter] = useState<GitFilter>('all');
  const [sessionFilter, setSessionFilter] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ key: string | null; target?: GitTarget } | null>(
    null,
  );
  const setSelectedKey = (key: string) => setSelection({ key });
  const selectedKey = selection?.key;
  const activeTarget = selection?.target === target ? target : null;
  const cancelPendingTarget =
    activeTarget?.entry && selectedKey && (isFetching || error)
      ? () => setSelectedKey(selectedKey)
      : undefined;
  // The item that is open although the owner chose none. It stays open when it leaves the filter.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [itemView, setItemView] = useState<{
    key: string;
    tab: ItemTab;
    entryId?: string | null;
    conversationFilter: ConversationFilter;
  } | null>(null);
  const [targeted, setTargeted] = useState<number | null>(null);
  const items = view?.items ?? [];
  // A target by URL waits for the items, which give its key.
  const targetKey = target?.key ?? items.find((item) => item.url === target?.url)?.key;
  if (target && targetKey && target.nonce !== targeted) {
    setTargeted(target.nonce);
    setFilter('all');
    setSessionFilter(null);
    setSelection({ key: targetKey, target });
    if (target.entry)
      setItemView({
        key: targetKey,
        entryId: conversationEntryId(target.entry),
        tab: target.entry.kind === 'conflict' ? 'conflicts' : 'conversation',
        conversationFilter: 'all',
      });
  }
  const [width, setWidth] = useStoredWidth(LIST_WIDTH_KEY, LIST_WIDTH);
  const rows = useRef<HTMLDivElement>(null);
  const filterRow = useRef<HTMLDivElement>(null);
  // Shift and an arrow move between the filters, the Session menu and the rows, and across to
  // the parts of the open item.
  const layout = useRef<HTMLDivElement>(null);
  useParts(layout);

  const titles = new Map((sessions ?? []).map((session) => [session.id, session.title]));
  const states = new Map((sessions ?? []).map((session) => [session.id, session.state]));
  const sources = sessionGroups(items, sessionId, titles);
  const grouped = sources.some((group) => group.sessionId !== sessionId);
  // A chosen session that lost its last item filters nothing.
  const chosenSession =
    grouped && sources.some((group) => group.sessionId === sessionFilter) ? sessionFilter : null;
  const sessionOptions: FilterOption[] = [
    { id: null, label: 'All sessions', count: items.length },
    ...sources.map((group) => ({
      id: group.sessionId,
      label: group.title,
      count: group.items.length,
    })),
  ];
  const groups = sessionGroups(
    filterItems(
      chosenSession
        ? items.filter((item) => sourceSession(item, sessionId) === chosenSession)
        : items,
      filter,
    ),
    sessionId,
    titles,
  );
  // The rows in the order on the screen, which the arrow keys follow.
  const shown = groups.flatMap((group) => group.items);
  const indexOf = new Map(shown.map((item, index) => [item.key, index]));
  const selected =
    items.find((item) => item.key === selectedKey) ??
    (activeTarget?.entry
      ? null
      : (items.find((item) => item.key === openedKey) ?? shown[0] ?? null));
  if (view && !isFetching && activeTarget?.entry && !selected && selectedKey !== null) {
    setSelection({ key: null, target: activeTarget });
  }
  if (selected && selected.key !== openedKey) setOpenedKey(selected.key);
  if (itemView && selected && itemView.key !== selected.key) setItemView(null);
  const tab = itemView?.tab ?? 'summary';
  const visibleTab = selected && itemTabs(selected).includes(tab) ? tab : 'summary';
  const conversationFilter = itemView?.conversationFilter ?? 'all';
  const remember = useNavigationDetail(
    {
      kind: 'git',
      explicit: selectedKey != null && selectedKey === selected?.key,
      entryId: itemView?.entryId ?? null,
      key: selected?.key ?? null,
      filter,
      sessionFilter,
      tab: visibleTab,
      conversationFilter,
    },
    (saved) => {
      setSelection(saved.explicit ? { key: saved.key } : null);
      setOpenedKey(saved.key);
      setItemView(
        saved.key
          ? {
              key: saved.key,
              entryId: saved.entryId,
              tab: saved.tab,
              conversationFilter: saved.conversationFilter,
            }
          : null,
      );
      setFilter(saved.filter);
      setSessionFilter(saved.sessionFilter);
    },
  );
  const chooseFilter = (next: GitFilter) => {
    setFilter(next);
    setOpenedKey(null);
  };
  // The row that Tab reaches: the selected one, else the first, when a filter hides it.
  const focusIndex = Math.max(
    0,
    shown.findIndex((item) => item.key === selected?.key),
  );
  const problem = view ? hostProblem(view.hosts) : null;
  const sourceOf = (item: HostItem) => {
    const group = sources.find((source) => source.items.includes(item));
    return group && group.sessionId !== sessionId
      ? { id: group.sessionId, title: group.title }
      : null;
  };

  const focusRow = (index: number) =>
    rows.current?.querySelectorAll<HTMLButtonElement>('button')[index]?.focus();
  const onRowKey = (event: KeyboardEvent, index: number) => {
    const next = step(event, index, shown.length, 'ArrowUp', 'ArrowDown');
    if (next === null) return;
    event.preventDefault();
    if (shown[next]!.key !== selected?.key) remember?.();
    setSelectedKey(shown[next]!.key);
    focusRow(next);
  };
  const onFilterKey = (event: KeyboardEvent, index: number) => {
    const next = step(event, index, gitFilters.length, 'ArrowLeft', 'ArrowRight');
    if (next === null) return;
    event.preventDefault();
    chooseFilter(gitFilters[next]!);
    filterRow.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  const openItem = (key: string) => {
    if (key !== selected?.key) remember?.();
    setFilter('all');
    setSessionFilter(null);
    setSelectedKey(key);
  };

  return (
    <div
      ref={layout}
      onClickCapture={cancelPendingTarget}
      onKeyDownCapture={cancelPendingTarget}
      className={styles.layout}
      style={{ gridTemplateColumns: `${width}px auto minmax(0, 1fr)` }}
    >
      <nav
        data-list-scroller
        className={styles.list}
        aria-label="Pull requests and issues"
        data-part-column
      >
        <div
          ref={filterRow}
          className={styles.filters}
          role="radiogroup"
          aria-label="Show"
          data-part
        >
          {gitFilters.map((item, index) => (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={filter === item}
              tabIndex={filter === item ? 0 : -1}
              onClick={() => chooseFilter(item)}
              onKeyDown={(event) => onFilterKey(event, index)}
            >
              {filterLabels[item]}
            </button>
          ))}
        </div>
        {grouped && (
          <FilterMenu
            label="Session"
            title="Filter by session"
            options={sessionOptions}
            value={chosenSession}
            onChange={(id) => {
              setSessionFilter(id);
              setOpenedKey(null);
            }}
          />
        )}
        {problem && <p className={styles.problem}>{problem}</p>}
        <ErrorText error={error?.message ?? null} />
        {shown.length === 0 ? (
          <p className={styles.empty}>
            {items.length === 0
              ? 'The pull requests and issues of the session appear here.'
              : 'Nothing here for this filter.'}
          </p>
        ) : (
          <div ref={rows} className={styles.groups} data-part data-part-start>
            {groups.map((group) => (
              <section key={group.sessionId} aria-label={grouped ? group.title : undefined}>
                {grouped && (
                  <div className={styles.groupHead}>
                    {states.has(group.sessionId) && (
                      <StateDot state={states.get(group.sessionId)!} />
                    )}
                    <h3 className={styles.groupTitle}>{group.title}</h3>
                    <span className={styles.groupCount} aria-hidden="true">
                      {group.items.length}
                    </span>
                  </div>
                )}
                <ul className={styles.rows}>
                  {group.items.map((item) => {
                    const index = indexOf.get(item.key)!;
                    return (
                      <li key={item.key}>
                        <ItemRow
                          item={item}
                          current={item.key === selected?.key}
                          focusable={index === focusIndex}
                          onSelect={() => {
                            if (item.key !== selected?.key) remember?.();
                            setSelectedKey(item.key);
                          }}
                          onKeyDown={(event) => onRowKey(event, index)}
                        />
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </nav>
      <WidthResizer label="Item list width" width={width} bounds={LIST_WIDTH} onWidth={setWidth} />
      <div
        className={styles.main}
        tabIndex={-1}
        data-main-scroller
        data-part-column
        data-part
        data-part-self
      >
        {activeTarget?.entry && selectedKey === null ? (
          <p role="status" className={styles.empty}>
            This pull request or issue is unavailable.
          </p>
        ) : selected ? (
          <GitItem
            key={selected.key}
            item={selected}
            items={items}
            agent={
              selected.sessionIds.length === 1
                ? sessions?.find((session) => session.id === selected.sessionIds[0])?.agent
                : undefined
            }
            sessionId={sessionId}
            source={sourceOf(selected)}
            {...(onShowSession ? { onShowSession } : {})}
            threads={view?.threads ?? []}
            onOpenItem={openItem}
            initialEntryId={itemView?.entryId ?? null}
            chosen={tab}
            conversationFilter={conversationFilter}
            onTab={(next, filter = conversationFilter) => {
              if (next !== visibleTab) remember?.();
              setItemView({ key: selected.key, tab: next, conversationFilter: filter });
            }}
            onFilter={(filter) =>
              setItemView({ key: selected.key, tab, conversationFilter: filter })
            }
            target={
              activeTarget &&
              targetKey === selected.key &&
              (!activeTarget.entry || (!isFetching && !error))
                ? activeTarget
                : null
            }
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
      {waiting > 0 && <CountBadge kind="waiting" count={waiting} />}
      {fixed > 0 && <CountBadge kind="fixed" count={fixed} />}
    </button>
  );
}
