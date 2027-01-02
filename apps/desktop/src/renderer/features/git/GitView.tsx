import { useNavigationDetail } from '../../navigation.ts';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { GitView as GitViewData, HostItem, Session } from '@sessionhub/protocol';
import { useGit, useSessions } from '../../api/queries.ts';
import { ErrorText } from '../../components/ErrorText.tsx';
import { StateDot } from '../../components/StateDot.tsx';
import { FilterMenu, type FilterOption } from '../../components/FilterMenu.tsx';
import { WidthResizer, useStoredWidth, type WidthBounds } from '../../components/WidthResizer.tsx';
import { NavigationLayout } from '../session/NavigationLayout.tsx';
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
  phaseGroups,
  sessionGroups,
  sourceSession,
  stateLabels,
  step,
  type GitFilter,
  type GitPhase,
  type ItemTab,
} from './git.ts';
import { CountBadge } from './CountBadge.tsx';
import { repositoryId, repositoryNames } from './repositories.ts';
import styles from './Git.module.css';

const LIST_WIDTH: WidthBounds = { min: 260, max: 560, default: 320 };
const LIST_WIDTH_KEY = 'sessionhub.gitListWidth';

function ProjectLayout({ navigation, children }: { navigation: ReactNode; children: ReactNode }) {
  const [width, setWidth] = useStoredWidth(LIST_WIDTH_KEY, LIST_WIDTH);
  return (
    <div
      className={styles.layout}
      style={{ gridTemplateColumns: `${width}px auto minmax(0, 1fr)` }}
    >
      {navigation}
      <WidthResizer label="Item list width" width={width} bounds={LIST_WIDTH} onWidth={setWidth} />
      {children}
    </div>
  );
}

interface GitViewProps {
  sessionId: string;
  /** Opens the session that an item comes from. */
  onShowSession?: (sessionId: string) => void;
  /** An entry to open, such as the entry of a clicked notification. */
  target?: GitTarget | null;
  /** Shows a review thread on code in the Changes tab. */
  onOpenInChanges?: (prUrl: string, hostThreadId: string) => void;
}

/** The pull requests and issues of a session and its child sessions. */
export function GitView(props: GitViewProps) {
  const { data: view, error, isFetching } = useGit(props.sessionId);
  const { data: sessions } = useSessions();
  return (
    <GitBrowser
      {...props}
      view={view}
      error={error?.message ?? null}
      isFetching={isFetching}
      sessions={sessions ?? []}
    />
  );
}

/**
 * Grouping changes the order of the rows without changing the open item. For a project,
 * pass an empty session ID even if the project has no phases. Its list stays on the left.
 */
export function GitBrowser({
  sessionId,
  view,
  error,
  isFetching,
  sessions,
  phases,
  stateDetails,
  onOpenInChanges,
  onShowSession,
  target = null,
}: GitViewProps & {
  view: GitViewData | undefined;
  error: string | null;
  isFetching: boolean;
  sessions: Array<Pick<Session, 'id' | 'title'> & Partial<Pick<Session, 'state' | 'agent'>>>;
  /** The phases of the project plan, earliest first. They add the grouping by phase. */
  phases?: GitPhase[];
  /** What to show under the state of an item, in place of its usual details. */
  stateDetails?: (item: HostItem) => ReactNode;
}) {
  // Null until the owner chooses: the list then opens on the pull requests, when it has any.
  const [chosenFilter, setFilter] = useState<GitFilter | null>(null);
  const [repoFilter, setRepoFilter] = useState<string | null>(null);
  const [repoFirst, setRepoFirst] = useState(false);
  const [phaseFirst, setPhaseFirst] = useState(true);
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
  // The item that a target opened. An issue among pull requests needs All to show its row.
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const items = view?.items ?? [];
  const revealsIssue = items.some((item) => item.key === revealedKey && item.kind !== 'pr');
  const filter =
    chosenFilter ?? (items.some((item) => item.kind === 'pr') && !revealsIssue ? 'pr' : 'all');
  // A target by URL waits for the items, which give its key.
  const targetKey = target?.key ?? items.find((item) => item.url === target?.url)?.key;
  if (target && targetKey && target.nonce !== targeted) {
    setTargeted(target.nonce);
    setFilter(null);
    setRevealedKey(targetKey);
    setSessionFilter(null);
    setRepoFilter(null);
    setSelection({ key: targetKey, target });
    if (target.entry)
      setItemView({
        key: targetKey,
        entryId: conversationEntryId(target.entry),
        tab: target.entry.kind === 'conflict' ? 'conflicts' : 'conversation',
        conversationFilter: 'all',
      });
    else if (target.summary) setItemView(null);
  }
  const rows = useRef<HTMLDivElement>(null);
  const filterRow = useRef<HTMLDivElement>(null);
  // Shift and an arrow follow the controls down the list and across to the open item.
  const layout = useRef<HTMLDivElement>(null);
  useParts(layout);

  const titles = new Map(sessions.map((session) => [session.id, session.title]));
  const states = new Map(sessions.map((session) => [session.id, session.state]));
  const sources = sessionGroups(items, sessionId, titles);
  const names = repositoryNames(items);
  const multipleRepos = names.size > 1;
  const multipleSessions = sources.length > 1;
  const chosenSession =
    multipleSessions && sources.some((group) => group.sessionId === sessionFilter)
      ? sessionFilter
      : null;
  const repo = multipleRepos && repoFilter && names.has(repoFilter) ? repoFilter : null;
  const bySession = (item: HostItem) =>
    !chosenSession || sourceSession(item, sessionId) === chosenSession;
  const byRepo = (item: HostItem) => !repo || repositoryId(item) === repo;
  const filtered = filterItems(items, filter);
  const repoScope = filtered.filter(bySession);
  const sessionScope = filtered.filter(byRepo);
  const repoCounts = Map.groupBy(repoScope, repositoryId);
  const sessionCounts = Map.groupBy(sessionScope, (item) => sourceSession(item, sessionId));
  const sessionOptions: FilterOption[] = [
    { id: null, label: 'All sessions', count: sessionScope.length },
    ...sources.map(({ sessionId: id, title }) => ({
      id,
      label: title,
      count: sessionCounts.get(id)?.length ?? 0,
    })),
  ];
  const repoOptions: FilterOption[] = [
    { id: null, label: 'All repositories', count: repoScope.length },
    ...Array.from(names, ([id, label]) => ({ id, label, count: repoCounts.get(id)?.length ?? 0 })),
  ];
  const showRepos = multipleRepos && !repo;
  const showSessions = !chosenSession && sources.some((group) => group.sessionId !== sessionId);
  const repositories = (rows: HostItem[]) =>
    Array.from(Map.groupBy(rows, repositoryId), ([id, items]) => ({
      id,
      title: names.get(id)!,
      items,
    }));
  const owners = (rows: HostItem[]) =>
    sessionGroups(rows, sessionId, titles).map((group) => ({ ...group, id: group.sessionId }));
  const byPhase = !!phases?.length && phaseFirst;
  const stages = (rows: HostItem[]) => phaseGroups(rows, phases ?? [], sessionId);
  const sessionsInside = byPhase || repoFirst;
  const showOuter = byPhase || (repoFirst ? showRepos : showSessions);
  const showInner = byPhase || (repoFirst ? showSessions : showRepos);
  const inner = repoFirst ? owners : repositories;
  type Section = { id: string; title: string; items: HostItem[]; step?: number };
  const scoped = repoScope.filter(byRepo);
  // Under a phase come its steps, and then the sessions of the items that no step links to.
  const groups = byPhase
    ? stages(scoped).map((group) => ({
        ...group,
        sections: [
          ...group.steps.map((step): Section => ({
            id: 'step:' + step.id,
            title: step.title,
            items: step.items,
            step: step.position,
          })),
          ...owners(group.rest),
        ] as Section[],
      }))
    : (repoFirst ? repositories : owners)(scoped).map((group) => ({
        ...group,
        position: undefined,
        sections: inner(group.items) as Section[],
      }));
  function heading(
    group: { id: string; title: string; items: HostItem[]; position?: number; step?: number },
    session: boolean,
    nested: boolean,
  ) {
    const state = session ? states.get(group.id) : undefined;
    const Heading = nested ? 'h4' : 'h3';
    return (
      <div className={nested ? styles.subhead : styles.groupHead}>
        {state && <StateDot state={state} />}
        {group.position && <span className={styles.phaseTag}>Phase {group.position}</span>}
        {group.step && (
          <span className={styles.stepNumber} title={'Step ' + group.step + ' of the plan'}>
            {String(group.step).padStart(2, '0')}
          </span>
        )}
        <Heading className={styles.groupTitle} title={group.title}>
          {group.title}
        </Heading>
        <span className={styles.groupCount} aria-hidden="true">
          {group.position
            ? group.items.length + (group.items.length === 1 ? ' item' : ' items')
            : group.items.length}
        </span>
      </div>
    );
  }
  const shown = groups.flatMap((group) => group.sections.flatMap((section) => section.items));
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
      repoFilter,
      repoFirst,
      phaseFirst,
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
      setRepoFilter(saved.repoFilter);
      setRepoFirst(saved.repoFirst);
      setPhaseFirst(saved.phaseFirst ?? true);
    },
  );
  const revealRow = useRef(false);
  useLayoutEffect(() => {
    revealRow.current = true;
  }, [selected?.key, targeted, repoFirst, byPhase, repo, chosenSession, filter]);
  useLayoutEffect(() => {
    if (!revealRow.current || !rows.current || rows.current.closest('[hidden]')) return;
    revealRow.current = false;
    rows.current.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' });
  });
  const chooseFilters = (next: GitFilter, repository: string | null, owner: string | null) => {
    setFilter(next);
    setRepoFilter(repository);
    setSessionFilter(owner);
    if (
      !selected ||
      (repository && repositoryId(selected) !== repository) ||
      (owner && sourceSession(selected, sessionId) !== owner) ||
      !filterItems([selected], next).length
    ) {
      setOpenedKey(null);
    }
  };
  const chooseFilter = (next: GitFilter) => chooseFilters(next, repo, chosenSession);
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

  useLayoutEffect(() => {
    if (activeTarget?.url && !activeTarget.entry && selected?.key === targetKey) {
      rows.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus();
    }
  }, [activeTarget, selected?.key, targetKey]);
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
    setRepoFilter(null);
    setSelectedKey(key);
  };

  const project = phases !== undefined || !sessionId;
  const navigation = (
    <nav
      className={styles.list}
      aria-label="Pull requests and issues"
      data-part-column={project || undefined}
    >
      <div
        ref={filterRow}
        className={styles.filters}
        role="radiogroup"
        aria-label="Show"
        data-part
        data-part-start={shown.length === 0 || undefined}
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
      {(phases?.length ? showRepos || showSessions : showRepos && showSessions) && (
        <div role="group" data-part aria-label="Group by" className={styles.grouping}>
          Group by
          {!!phases?.length && (
            <button aria-pressed={byPhase} onClick={() => setPhaseFirst(true)}>
              Phase
            </button>
          )}
          {showSessions && (
            <button
              aria-pressed={!byPhase && !repoFirst}
              onClick={() => {
                setPhaseFirst(false);
                setRepoFirst(false);
              }}
            >
              Session
            </button>
          )}
          {showRepos && (
            <button
              aria-pressed={!byPhase && repoFirst}
              onClick={() => {
                setPhaseFirst(false);
                setRepoFirst(true);
              }}
            >
              Repository
            </button>
          )}
        </div>
      )}
      <div role="group" aria-label="Filter by" className={styles.menus}>
        {(multipleRepos || multipleSessions) && <span>Filter by</span>}
        {multipleRepos && (
          <FilterMenu
            label="Repository"
            title="Filter by repository"
            options={repoOptions}
            value={repo}
            onChange={(id) => chooseFilters(filter, id, chosenSession)}
          />
        )}
        {multipleSessions && (
          <FilterMenu
            label="Session"
            title="Filter by session"
            options={sessionOptions}
            value={chosenSession}
            onChange={(id) => chooseFilters(filter, repo, id)}
          />
        )}
      </div>
      {(multipleRepos || multipleSessions || filter !== 'all') && (
        <div className={styles.total}>
          {shown.length} {shown.length === 1 ? 'item' : 'items'}
          {(filter !== 'all' || repo || chosenSession) && (
            <button
              onClick={() => {
                setFilter('all');
                setRepoFilter(null);
                setSessionFilter(null);
                filterRow.current?.querySelector('button')?.focus();
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      )}
      {problem && <p className={styles.problem}>{problem}</p>}
      <ErrorText error={error} />
      {shown.length === 0 ? (
        <p className={styles.empty}>
          {items.length === 0
            ? project
              ? 'The pull requests and issues of the project sessions appear here.'
              : 'The pull requests and issues of the session appear here.'
            : 'Nothing here for this filter.'}
        </p>
      ) : (
        <div ref={rows} data-list-scroller className={styles.groups} data-part data-part-start>
          {groups.map((group) => (
            <section key={group.id} aria-label={showOuter ? group.title : undefined}>
              {showOuter && heading(group, !byPhase && !repoFirst, false)}
              {group.sections.map((section) => (
                <section key={section.id} aria-label={showInner ? section.title : undefined}>
                  {showInner && heading(section, !section.step && sessionsInside, showOuter)}
                  <ul className={styles.rows}>
                    {section.items.map((item) => {
                      const index = indexOf.get(item.key)!;
                      return (
                        <li key={item.key}>
                          <ItemRow
                            item={item}
                            repository={
                              byPhase && multipleRepos ? names.get(repositoryId(item)) : undefined
                            }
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
            </section>
          ))}
        </div>
      )}
    </nav>
  );
  const main = (
    <div
      className={styles.main}
      onChangeCapture={() => {
        if (selected && !selectedKey) setSelectedKey(selected.key);
      }}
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
              ? sessions.find((session) => session.id === selected.sessionIds[0])?.agent
              : undefined
          }
          sessionId={sessionId || sourceSession(selected, sessionId)}
          source={sourceOf(selected)}
          {...(stateDetails ? { stateDetails: stateDetails(selected) } : {})}
          {...(onShowSession && titles.has(sourceSession(selected, sessionId))
            ? { onShowSession }
            : {})}
          threads={view?.threads ?? []}
          onOpenItem={openItem}
          initialEntryId={itemView?.entryId ?? null}
          chosen={tab}
          conversationFilter={conversationFilter}
          onTab={(next, filter = conversationFilter) => {
            if (next !== visibleTab) remember?.();
            setItemView({ key: selected.key, tab: next, conversationFilter: filter });
          }}
          onFilter={(filter) => setItemView({ key: selected.key, tab, conversationFilter: filter })}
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
  );
  const Layout = project ? ProjectLayout : NavigationLayout;
  return (
    <div
      ref={layout}
      onClickCapture={cancelPendingTarget}
      onKeyDownCapture={cancelPendingTarget}
      className={styles.view}
      data-tour="session-git"
    >
      <Layout navigation={navigation}>{main}</Layout>
    </div>
  );
}

function ItemRow({
  item,
  repository,
  current,
  focusable,
  onSelect,
  onKeyDown,
}: {
  item: HostItem;
  /** The name of the repository, for a list that mixes repositories under one heading. */
  repository?: string | undefined;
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
      <span className={styles.number}>
        {repository}#{item.number}
      </span>
      <span className={styles.title}>{item.title || item.url}</span>
      {waiting > 0 && <CountBadge kind="waiting" count={waiting} />}
      {fixed > 0 && <CountBadge kind="fixed" count={fixed} />}
    </button>
  );
}
