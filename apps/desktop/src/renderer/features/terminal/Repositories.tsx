import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Artifact, ArtifactRequest, HostItem } from '@sessionhub/protocol';
import { NavigationContext, repositoryControl } from '../../navigation.ts';
import { useSessions } from '../../api/queries.ts';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { Icon } from '../../components/Icon.tsx';
import { plural } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import git from '../git/Git.module.css';
import { filterLabels, stateLabels } from '../git/git.ts';
import { RepositorySession } from './RepositorySession.tsx';
import {
  isGitItemUrl,
  repositoryRequestCount,
  repositoryItems,
  type RepositoryItem,
} from './repositoryItems.ts';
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
  expanded: string[];
  filteredRequest?: number | null;
}
/** The panel opens on the pull requests. */
export const initialRepositories: RepositorySelection = { filter: 'pr', expanded: [] };

export const RepositoryChoices = createContext<
  [RepositorySelection, (next: RepositorySelection) => void] | null
>(null);

function useRepositoryChoices() {
  const local = useState<RepositorySelection>(initialRepositories);
  return useContext(RepositoryChoices) ?? local;
}

function counts(items: RepositoryItem[]) {
  const prs = items.filter((item) => item.kind === 'pr').length;
  const issues = items.length - prs;
  return [prs && plural(prs, 'PR'), issues && plural(issues, 'issue')].filter(Boolean).join(' · ');
}

function Source({
  items,
  title,
  id,
  showSession,
  renderItem,
  grouped,
  reveal,
  repo,
}: {
  showSession: ((id: string) => void) | undefined;
  renderItem: (item: RepositoryItem, compact: boolean) => ReactNode;
  items: RepositoryItem[];
  title: string;
  id: string;
  grouped: boolean;
  reveal: boolean;
  repo: string;
}) {
  const [selection, choose] = useRepositoryChoices();
  const key = JSON.stringify([repo, id]);
  const [temporary, setTemporary] = useState(false);
  const expanded = selection.expanded.includes(key);
  function setExpanded(value: boolean) {
    if (value !== expanded)
      choose({
        ...selection,
        expanded: value
          ? [...selection.expanded, key]
          : selection.expanded.filter((k) => k !== key),
      });
  }
  const hasCount = grouped && items.length > 1;
  const collapsible = hasCount && !reveal;
  const shown = expanded || reveal || temporary;
  return (
    <div
      className={grouped ? styles.line : undefined}
      onFocus={() => {
        if (!collapsible) setTemporary(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setTemporary(false);
      }}
    >
      {grouped &&
        (showSession ? (
          <button className={styles.title} title={title} onClick={() => showSession(id)}>
            {title}
          </button>
        ) : (
          <span className={styles.title}>{title}</span>
        ))}
      {hasCount && (
        <button
          aria-expanded={shown}
          aria-disabled={reveal || undefined}
          onClick={() => {
            if (!reveal) {
              setTemporary(false);
              setExpanded(!shown);
            }
          }}
        >
          {counts(items)} {shown ? '▾' : '▸'}
        </button>
      )}
      {(!collapsible || shown) &&
        items.map((item) => renderItem(item, grouped && !collapsible && !reveal))}
    </div>
  );
}

export function Repositories({
  children,
  items,
  artifacts,
  openArtifact,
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
  children?: ReactNode;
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
  const [selection, choose] = useRepositoryChoices();
  const setFilter = (filter: RepositorySelection['filter']) =>
    choose({ ...selection, filter, chosen: true, filteredRequest: asked?.id ?? null });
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
  const [focused, setFocused] = useState<{
    key: string;
    source: string;
    filter: typeof filter;
    control: HTMLElement;
  } | null>(null);
  const moved =
    focused &&
    rows.find(
      (row) =>
        (row.key === focused.key || row.gitKey === focused.key) &&
        (row.source !== focused.source || filter !== focused.filter || row.key !== focused.key),
    );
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
    if (row) repositoryControl(row, focused.control.tagName)?.focus();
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
    const hidden =
      filter !== 'all' &&
      rows.some(
        (row) =>
          row.kind !== filter &&
          row.artifacts.some(
            (a) => focus?.id === a.id || (revealRequest && asked.artifactIds.includes(a.id)),
          ),
      );
    if (hidden) choose({ ...selection, filter: 'all' });
  }, [asked, rows, focus, filter, selection, choose]);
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

  function renderItem(item: RepositoryItem, compact = false) {
    const { artifacts: records, state, url } = item;
    const artifact = records.find((record) => record.pr) ?? records[0];
    const pr = item.kind === 'pr';
    const requested = records.find((record) => asked?.artifactIds.includes(record.id));
    const content = (
      <>
        <span className={git.stateColor} data-state={state}>
          <Icon name={pr ? 'pullRequest' : 'issue'} size={13} />
          {pr ? 'PR' : 'Issue'}
          {item.number && ' #' + item.number}
        </span>
        {(!compact || !item.number) && <span className={styles.title}>{item.title}</span>}
        {(!compact || state === 'draft') && <small>{stateLabels[state]}</small>}
      </>
    );
    const title = item.title + ' · ' + stateLabels[state];
    const mark = () => {
      if (requested) markOpened(...records.map((record) => record.id));
    };
    return (
      <div
        key={item.key}
        data-repository-item={item.key}
        data-git-key={item.gitKey}
        onFocus={(event) =>
          setFocused({ key: item.key, source: item.source, filter, control: event.target })
        }
        onBlur={() => setFocused(null)}
        data-artifact={records.length ? records.map((record) => record.id).join(' ') : undefined}
        data-asked={requested && true}
        className={compact ? styles.compact : styles.full}
      >
        <a
          className={styles.item}
          href={artifact?.url || url || '#'}
          title={title}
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
          {content}
        </a>
        {requested && opened.includes(requested.id) && <Badge>Opened</Badge>}
        {artifact && (
          <ReviewBadges includeState={false} artifact={artifact} onOpenThreads={onOpenThreads} />
        )}
      </div>
    );
  }

  const shown = rows.some((row) => filter === 'all' || row.kind === filter);
  return (
    <div ref={panel} className={styles.panel}>
      <ChipRow>
        {(['all', 'pr', 'issue'] as const).map((kind) => (
          <Chip key={kind} pressed={kind === filter} onClick={() => setFilter(kind)}>
            {filterLabels[kind]}
          </Chip>
        ))}
      </ChipRow>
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
        {filter !== 'issue' && children}
        {!shown && (filter === 'issue' || !children) && <p>Nothing here for this filter.</p>}
        {Array.from(
          Map.groupBy(rows, (row) => row.repo),
          ([repo, all]) => {
            const matches = all.filter((row) => filter === 'all' || row.kind === filter);
            if (!matches.length) return null;
            const bases = new Set(all.map((row) => row.base).filter(Boolean));
            const base = bases.size === 1 ? [...bases][0] : null;
            const groups = Map.groupBy(matches, (row) => row.source);
            const ids = [...groups.keys()].sort(
              (a, b) => Number(b === sessionId) - Number(a === sessionId),
            );
            const name = all[0]!.name;
            return (
              <section key={repo} aria-label={name}>
                <div className={styles.line}>
                  <code>{name}</code>
                  {base && (
                    <small>
                      <Icon name="branch" size={13} /> Base branch · {base}
                    </small>
                  )}
                </div>
                {filter === 'all' && (
                  <small>
                    {multiple && plural(groups.size, 'session') + ' · '}
                    {counts(matches)}
                  </small>
                )}
                {ids.map((id) => {
                  const title = titles.get(id) ?? (id === sessionId ? 'This session' : undefined);
                  const openSession = id !== sessionId && titles.has(id) ? showSession : undefined;
                  const group = groups.get(id)!;
                  if (filter === 'all') {
                    const reveal = group.some((row) =>
                      row.artifacts.some(
                        (a) => asked?.artifactIds.includes(a.id) || focus?.id === a.id,
                      ),
                    );
                    return (
                      <Source
                        key={id}
                        id={id}
                        title={title ?? 'No linked session'}
                        grouped={multiple}
                        repo={repo}
                        reveal={
                          reveal ||
                          group.some(
                            (row) =>
                              row === moved ||
                              row.key === restoring ||
                              (restoring && row.gitKey === restoring),
                          )
                        }
                        items={group}
                        renderItem={renderItem}
                        showSession={openSession}
                      />
                    );
                  }
                  return group.map((item) => (
                    <div key={item.key}>
                      {renderItem(item)}
                      {multiple && (
                        <RepositorySession
                          title={title}
                          onOpen={openSession && (() => openSession(id))}
                        />
                      )}
                    </div>
                  ));
                })}
              </section>
            );
          },
        )}
      </div>
    </div>
  );
}
