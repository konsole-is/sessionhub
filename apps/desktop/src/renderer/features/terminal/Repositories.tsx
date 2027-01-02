import { createContext, useContext, useLayoutEffect, useEffect, useRef, useState } from 'react';
import {
  isGitItemUrl,
  type Artifact,
  type ArtifactRequest,
  type HostItem,
  type ProjectRepository,
} from '@sessionhub/protocol';
import { NavigationContext, repositoryControl } from '../../navigation.ts';
import { useSessions } from '../../api/queries.ts';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { Icon } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import git from '../git/Git.module.css';
import { filterLabels, stateLabels, type ItemState } from '../git/git.ts';
import { repositoryRequestCount, repositoryItems, type RepositoryItem } from './repositoryItems.ts';
import {
  groupRepositories,
  hasWords,
  isOpenItem,
  matchesQuery,
  pastCount,
  quietRepositories,
  type QuietRepository,
  type RepositoryGroup,
} from './repositoryGroups.ts';
import { bridge } from '../../api/bridge.ts';
import { Badge } from '../../components/Badge.tsx';
import {
  RequestNote,
  ReviewBadges,
  useOpenedArtifacts,
  type OtherRequested,
  type ArtifactFocus,
} from '../overview/Artifacts.tsx';
import styles from './Repositories.module.css';

export interface RepositorySelection {
  filter: 'all' | 'pr' | 'issue';
  /** True after the owner chose the filter. Until then a panel without pull requests shows all. */
  chosen?: boolean;
  /** The words of the search field. */
  query?: string;
  /** The repositories that the owner opened or closed. The others follow their open work. */
  open: Record<string, boolean>;
  /** How many merged and closed items the owner lets each repository show. */
  past: Record<string, number>;
  /** The request that was there when the owner last chose a filter or a search. */
  filteredRequest?: number | null;
}
/** The panel opens on the pull requests. */
export const initialRepositories: RepositorySelection = { filter: 'pr', open: {}, past: {} };

export const RepositoryChoices = createContext<
  [RepositorySelection, (next: RepositorySelection) => void] | null
>(null);

function useRepositoryChoices() {
  const local = useState<RepositorySelection>(initialRepositories);
  return useContext(RepositoryChoices) ?? local;
}

/** A panel with more repositories than this has a search field. */
const SEARCH_ABOVE = 4;
/** The latest merged and closed items that a repository without open work shows at once. */
const LATEST = 5;
/** How many merged and closed items one click adds. */
const PAGE = 10;

/** The states that the icon and the place in the list do not already tell. */
const shortState: Partial<Record<ItemState, string>> = {
  draft: 'Draft',
  closed: 'Closed',
  not_planned: 'Closed',
  unknown: stateLabels.unknown,
};

const latest = (group: RepositoryGroup) => (group.open.length ? 0 : LATEST);

function Chevron({ open }: { open: boolean }) {
  return (
    <span className={styles.chevron} data-open={open || undefined}>
      <Icon name="chevron" size={12} />
    </span>
  );
}

/** The line of a repository. It stays in view while the items of the repository scroll. */
function Heading({
  group,
  open,
  fixed,
  onToggle,
}: {
  group: RepositoryGroup;
  open: boolean;
  /** True while something in the repository has to show, so the line cannot close it. */
  fixed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.heading}
      data-list-heading
      title={group.path + (group.base ? ' · Base branch ' + group.base : '')}
      aria-expanded={open}
      aria-disabled={fixed || undefined}
      onClick={() => {
        if (!fixed) onToggle();
      }}
    >
      <Chevron open={open} />
      <span className={styles.name} data-quiet={!group.open.length || undefined}>
        {group.name}
      </span>{' '}
      {group.open.length > 0 && <span className={styles.open}>{group.open.length} open</span>}{' '}
      {group.past.length > 0 && (
        <span className={styles.past}>{pastCount(group.past, 'done')}</span>
      )}
    </button>
  );
}

function Quiet({ repositories }: { repositories: QuietRepository[] }) {
  return (
    <p className={styles.quiet}>
      No pull requests or issues yet in{' '}
      {repositories.map(({ label, path }, i) => (
        <span key={path}>
          {i > 0 && ', '}
          <code title={path}>{label}</code>
        </span>
      ))}
    </p>
  );
}

/**
 * The pull requests and issues of a session or a project, by repository. Open work shows
 * first. Merged and closed items wait behind their count, except those that a request, a link
 * or the focus points at.
 */
export function Repositories({
  items,
  artifacts,
  openArtifact,
  checkouts = [],
  sessionId,
  open,
  showSession,
  onOpenThreads,
  asked,
  other,
  focus,
  onFocused,
  visible,
}: {
  items: HostItem[];
  artifacts: Artifact[];
  openArtifact: (artifact: Artifact) => Promise<void>;
  /** The checkouts of a project. Those without an item are named under the list. */
  checkouts?: ProjectRepository[];
  /** Null for a project, whose sessions are all equal. */
  sessionId: string | null;
  open: ((url: string) => void) | undefined;
  showSession: ((id: string) => void) | undefined;
  onOpenThreads: (url: string) => void;
  asked: ArtifactRequest | null;
  other: OtherRequested | undefined;
  focus: ArtifactFocus | null;
  onFocused: (() => void) | undefined;
  visible: boolean;
}) {
  const { data: sessions } = useSessions();
  const titles = new Map(sessions?.map((s) => [s.id, s.title]));
  const openable = new Set(sessions?.filter((s) => s.state !== 'archived').map((s) => s.id));
  const [selection, choose] = useRepositoryChoices();
  const query = selection.query?.trim() ?? '';
  const narrow = (next: Pick<RepositorySelection, 'filter' | 'chosen'> | { query: string }) =>
    choose({ ...selection, ...next, filteredRequest: asked?.id ?? null });
  const list = useRef<HTMLDivElement>(null);
  useArrowList(list, { items: 'button, a', rows: true });
  const panel = useRef<HTMLDivElement>(null);
  function focusResult(index = 0) {
    const controls = list.current?.querySelectorAll<HTMLElement>('button,a');
    const target = controls?.length
      ? controls[Math.min(index, controls.length - 1)]
      : panel.current?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    target?.focus();
  }
  const listFocus = useRef<{ control: HTMLElement; index: number } | null>(null);
  const rows = repositoryItems(items, artifacts, sessionId);
  const filter =
    selection.chosen || rows.some((row) => row.kind === 'pr') ? selection.filter : 'all';
  const restoring = useContext(NavigationContext)?.restoringRepositoryItem;
  const [focused, setFocused] = useState<{ key: string; control: HTMLElement } | null>(null);
  const titleOf = (row: RepositoryItem) =>
    titles.get(row.source) ?? (row.source === sessionId ? 'This session' : undefined);
  const matches = (row: RepositoryItem) =>
    (filter === 'all' || row.kind === filter) && (!query || matchesQuery(row, query, titleOf(row)));
  useLayoutEffect(() => {
    if (
      !focused ||
      focused.control.isConnected ||
      !visible ||
      document.activeElement !== document.body
    )
      return;
    const elements = list.current?.querySelectorAll<HTMLElement>('[data-repository-item]');
    const row = Array.from(elements ?? []).find(
      (el) => el.dataset.repositoryItem === focused.key || el.dataset.gitKey === focused.key,
    );
    const { control } = focused;
    if (row) repositoryControl(row, control.tagName, control.getAttribute('aria-label'))?.focus();
  });
  useLayoutEffect(() => {
    const previous = listFocus.current;
    if (
      !previous ||
      previous.control.isConnected ||
      !visible ||
      document.activeElement !== document.body
    )
      return;
    focusResult(previous.index);
  });
  const multiple = rows.some((row) => row.source !== sessionId);
  const { opened, markOpened } = useOpenedArtifacts(asked);
  useLayoutEffect(() => {
    const revealRequest = asked && asked.id !== selection.filteredRequest;
    if (!focus && !revealRequest) return;
    const hidden = rows.filter(
      (row) =>
        !matches(row) &&
        row.artifacts.some(
          (a) => focus?.id === a.id || (revealRequest && asked.artifactIds.includes(a.id)),
        ),
    );
    if (hidden.length)
      choose({
        ...selection,
        filter: hidden.every((row) => row.kind === filter) ? filter : 'all',
        query: '',
      });
  });
  const requested = asked?.artifactIds[0];
  const scrolled = useRef<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    const id = focus?.id ?? requested;
    if (id === undefined || (!focus && scrolled.current === asked?.id)) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-artifact~="${id}"] :is(button,a)`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'nearest' });
    if (focus) {
      el.focus();
      onFocused?.();
    }
    if (asked) scrolled.current = asked.id;
  }, [visible, asked, focus, onFocused, requested]);

  /** True for an item that a request or a link points at. */
  const pointedAt = (row: RepositoryItem) =>
    row.artifacts.some((a) => asked?.artifactIds.includes(a.id) || focus?.id === a.id);
  /** True for an item that has to show, also when it is merged. */
  const kept = (row: RepositoryItem) =>
    pointedAt(row) ||
    [row.key, row.gitKey].some((key) => key && (key === focused?.key || key === restoring));

  function renderItem(item: RepositoryItem) {
    const { artifacts: records, state, url } = item;
    const artifact = records.find((record) => record.pr) ?? records[0];
    const pr = item.kind === 'pr';
    const requested = records.find((record) => asked?.artifactIds.includes(record.id));
    const number = item.number ? ' #' + item.number : '';
    const session = titleOf(item);
    const openSession = item.source !== sessionId && openable.has(item.source) && showSession;
    const mark = () => {
      if (requested) markOpened(...records.map((record) => record.id));
    };
    return (
      <div
        key={item.key}
        data-repository-item={item.key}
        data-git-key={item.gitKey}
        onFocus={(event) => setFocused({ key: item.key, control: event.target })}
        onBlur={() => setFocused(null)}
        data-artifact={records.length ? records.map((record) => record.id).join(' ') : undefined}
        data-asked={requested && true}
        data-past={!isOpenItem(item) || undefined}
        className={styles.row}
      >
        <a
          className={styles.item}
          href={artifact?.url || url || '#'}
          title={[item.title, stateLabels[state], multiple && session].filter(Boolean).join(' · ')}
          aria-label={[(pr ? 'PR' : 'Issue') + number, item.title, stateLabels[state]].join(', ')}
          onClick={(event) => {
            event.preventDefault();
            mark();
            if (item.gitUrl && open && !event.shiftKey && isGitItemUrl(url)) open(item.gitUrl);
            else if (artifact) void openArtifact(artifact);
            else if (url) void bridge().openUrl(url);
          }}
          onAuxClick={(event) => {
            if (event.button === 1 && url) mark();
          }}
        >
          <span className={git.stateColor} data-state={state}>
            <Icon name={pr ? 'pullRequest' : 'issue'} size={13} />
          </span>
          <span className={styles.title}>{item.title}</span>
          <small>{[shortState[state], number.trim()].filter(Boolean).join(' · ')}</small>
        </a>
        {multiple && (isOpenItem(item) || query) && (
          <small className={styles.source}>
            {!session ? (
              'No linked session'
            ) : openSession ? (
              <button
                type="button"
                aria-label={'Open session ' + session}
                onClick={() => openSession(item.source)}
              >
                {session}
              </button>
            ) : (
              session
            )}
          </small>
        )}
        {requested && opened.includes(requested.id) && <Badge>Opened</Badge>}
        {item.pullRequestStatus && (
          <ReviewBadges
            includeState={false}
            pr={item.pullRequestStatus}
            url={item.gitUrl ?? url}
            onOpenThreads={onOpenThreads}
          />
        )}
      </div>
    );
  }

  function renderPast(group: RepositoryGroup) {
    const { repo, past } = group;
    if (query) return past.map(renderItem);
    const first = latest(group);
    const shown = Math.min(selection.past[repo] ?? first, past.length);
    const left = past.length - shown;
    const show = (count: number) =>
      choose({ ...selection, past: { ...selection.past, [repo]: count } });
    const all = pastCount(past, 'merged or closed');
    return (
      <>
        {first === 0 && shown > 0 && (
          <button type="button" className={styles.more} aria-expanded onClick={() => show(0)}>
            <Chevron open /> {all}
          </button>
        )}
        {past.filter((row, i) => i < shown || kept(row)).map(renderItem)}
        {left > 0 && (
          <button
            type="button"
            className={styles.more}
            aria-expanded={shown > 0 ? undefined : false}
            onClick={() => show(shown + PAGE)}
          >
            <Chevron open={false} />{' '}
            {shown === 0 ? all : left > PAGE ? `Show ${PAGE} more of ${left}` : `Show ${left} more`}
          </button>
        )}
      </>
    );
  }

  const groups = groupRepositories(rows.filter(matches));
  const working = groups.some((group) => group.open.length);
  const quiet = quietRepositories(checkouts, rows, sessions ?? []);
  const quietShown = query ? quiet.filter(({ path }) => hasWords(path, query)) : quiet;
  const repositories = new Set(rows.map((row) => row.repo)).size + quiet.length;
  return (
    <div ref={panel} className={styles.panel}>
      <ChipRow>
        {(['all', 'pr', 'issue'] as const).map((kind) => (
          <Chip
            key={kind}
            pressed={kind === filter}
            onClick={() => narrow({ filter: kind, chosen: true })}
          >
            {filterLabels[kind]}
          </Chip>
        ))}
      </ChipRow>
      {(repositories > SEARCH_ABOVE || query) && (
        <input
          type="search"
          className={styles.search}
          placeholder="Find a repository, title or session"
          aria-label="Find a repository, title or session"
          value={selection.query ?? ''}
          onChange={(event) => narrow({ query: event.target.value })}
        />
      )}
      {asked && (
        <RequestNote
          targetCount={repositoryRequestCount(artifacts, asked.artifactIds)}
          asked={asked}
          other={other}
          onDismiss={() => focusResult()}
        />
      )}
      <div
        ref={list}
        data-list-scroller
        className={styles.results}
        onFocusCapture={(event) => {
          const controls = event.currentTarget.querySelectorAll<HTMLElement>('button,a');
          listFocus.current = {
            control: event.target,
            index: Array.from(controls).indexOf(event.target),
          };
        }}
        onBlurCapture={() => {
          listFocus.current = null;
        }}
      >
        {groups.map((group, i) => {
          const { repo } = group;
          const items = [...group.open, ...group.past];
          const fixed = query !== '' || items.some(pointedAt);
          const byItself = group.open.length > 0 || (!working && i === 0);
          const open = fixed || items.some(kept) || (selection.open[repo] ?? byItself);
          return (
            <section key={repo} aria-label={group.path}>
              <Heading
                group={group}
                open={open}
                fixed={fixed}
                onToggle={() =>
                  choose({ ...selection, open: { ...selection.open, [repo]: !open } })
                }
              />
              {open && (
                <div className={styles.items}>
                  {group.open.map(renderItem)}
                  {renderPast(group)}
                </div>
              )}
            </section>
          );
        })}
        {!groups.length && !quietShown.length && (
          <p>{query ? 'Nothing matches the search.' : 'Nothing here for this filter.'}</p>
        )}
        {quietShown.length > 0 && <Quiet repositories={quietShown} />}
      </div>
    </div>
  );
}
