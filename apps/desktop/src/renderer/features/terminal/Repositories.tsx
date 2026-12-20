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
import { useSessions } from '../../api/queries.ts';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { Icon } from '../../components/Icon.tsx';
import { plural } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { filterLabels, stateLabels } from '../git/git.ts';
import { repositoryItems, type RepositoryItem } from './repositoryItems.ts';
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
  expanded: string[];
  request?: number;
}
export const RepositoryChoices = createContext<
  [RepositorySelection, (next: RepositorySelection) => void] | null
>(null);

function useRepositoryChoices() {
  const local = useState<RepositorySelection>({ filter: 'all', expanded: [] });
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
  const collapsible = grouped && items.length > 1 && !reveal;
  return (
    <div
      className={grouped ? styles.line : undefined}
      onFocus={() => {
        if (!collapsible) setExpanded(true);
      }}
      onBlur={(event) => {
        if (!collapsible && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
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
      {collapsible && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {counts(items)} {expanded ? '▾' : '▸'}
        </button>
      )}
      {(!collapsible || expanded) &&
        items.map((item) => renderItem(item, grouped && !collapsible && !reveal))}
    </div>
  );
}

export function Repositories({
  items,
  artifacts,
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
  sessionId: string;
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
  const { filter } = selection;
  const setFilter = (filter: RepositorySelection['filter']) => choose({ ...selection, filter });
  const list = useRef<HTMLDivElement>(null);
  useArrowList(list, { items: 'button, a', rows: true });
  const rows = repositoryItems(items, artifacts, sessionId);
  const multiple = rows.some((row) => row.source !== sessionId);
  const { opened, markOpened } = useOpenedArtifacts(asked);
  useLayoutEffect(() => {
    const newRequest = asked && asked.id !== selection.request;
    if (!focus && !newRequest) return;
    const hidden =
      filter !== 'all' &&
      artifacts.some(
        (a) =>
          a.kind !== filter &&
          (focus?.id === a.id || (newRequest && asked.artifactIds.includes(a.id))),
      );
    if (hidden || newRequest)
      choose({
        ...selection,
        filter: hidden ? 'all' : filter,
        ...(newRequest ? { request: asked.id } : {}),
      });
  }, [asked, artifacts, focus, filter, selection, choose]);
  const requested = asked?.artifactIds[0];
  const scrolled = useRef<number | null>(null);
  useEffect(() => {
    if (!visible) return;
    const id = focus?.id ?? requested;
    if (id === undefined || (!focus && scrolled.current === asked?.id)) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-artifact="${id}"] :is(button,a)`);
    if (!el) return;
    el.scrollIntoView?.({ block: 'nearest' });
    if (focus) {
      el.focus();
      onFocused?.();
    }
    if (asked) scrolled.current = asked.id;
  }, [visible, asked, focus, onFocused, requested]);

  function renderItem(item: RepositoryItem, compact = false) {
    const { artifact, state, url } = item;
    const pr = item.kind === 'pr';
    const requested = artifact && asked?.artifactIds.includes(artifact.id);
    const content = (
      <>
        <span data-state={state}>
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
      if (artifact) markOpened(artifact.id);
    };
    return (
      <div
        key={item.key}
        data-artifact={artifact?.id}
        data-asked={requested || undefined}
        className={compact ? styles.compact : styles.full}
      >
        {item.tracked && open && !artifact ? (
          <button
            className={styles.item}
            title={title}
            onClick={(event) => {
              mark();
              if (event.shiftKey) void bridge().openUrl(url);
              else open(url);
            }}
          >
            {content}
          </button>
        ) : (
          <a
            className={styles.item}
            href={url}
            title={title}
            onClick={(event) => {
              event.preventDefault();
              mark();
              if (item.tracked && open && !event.shiftKey) open(url);
              else if (url) void bridge().openUrl(url);
            }}
            onAuxClick={(event) => {
              if (event.button === 1) mark();
            }}
          >
            {content}
          </a>
        )}
        {requested && opened.includes(artifact.id) && <Badge>Opened</Badge>}
        {artifact && <ReviewBadges artifact={artifact} onOpenThreads={onOpenThreads} />}
      </div>
    );
  }

  const shown = rows.some((row) => filter === 'all' || row.kind === filter);
  return (
    <div className={styles.panel}>
      <ChipRow>
        {(['all', 'pr', 'issue'] as const).map((kind) => (
          <Chip key={kind} pressed={kind === filter} onClick={() => setFilter(kind)}>
            {filterLabels[kind]}
          </Chip>
        ))}
      </ChipRow>
      {asked && (
        <RequestNote
          asked={asked}
          other={other}
          onDismiss={() => list.current?.querySelector<HTMLElement>('button,a')?.focus()}
        />
      )}
      <div ref={list} data-list-scroller className={styles.results}>
        {!shown && <p>Nothing here for this filter.</p>}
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
                  const title =
                    titles.get(id) ?? (id === sessionId ? 'This session' : 'No linked session');
                  const group = groups.get(id)!;
                  if (filter === 'all') {
                    const reveal = group.some(
                      (row) =>
                        row.artifact &&
                        (asked?.artifactIds.includes(row.artifact.id) ||
                          focus?.id === row.artifact.id),
                    );
                    return (
                      <Source
                        key={id}
                        id={id}
                        title={title}
                        grouped={multiple}
                        repo={repo}
                        reveal={reveal}
                        items={group}
                        renderItem={renderItem}
                        showSession={id !== sessionId && titles.has(id) ? showSession : undefined}
                      />
                    );
                  }
                  return group.map((item) => (
                    <div key={item.key}>
                      {renderItem(item)}
                      {multiple && <small>{title}</small>}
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
