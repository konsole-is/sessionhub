import { useRef, useState } from 'react';
import type { HostItem } from '@sessionhub/protocol';
import { useSessions } from '../../api/queries.ts';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { Icon } from '../../components/Icon.tsx';
import { plural } from '../../components/format.ts';
import { useArrowList } from '../../keys/useArrowList.ts';
import { filterItems, filterLabels, itemState, sessionGroups, stateLabels } from '../git/git.ts';
import { repositoryId, repositoryNames } from '../git/repositories.ts';
import styles from './Repositories.module.css';

function counts(items: HostItem[]) {
  const prs = items.filter((item) => item.kind === 'pr').length;
  const issues = items.length - prs;
  return [prs && plural(prs, 'PR'), issues && plural(issues, 'issue')].filter(Boolean).join(' · ');
}

type Navigation = {
  open: (url: string) => void;
  showSession?: ((id: string) => void) | undefined;
};

function Item({
  item,
  open,
  compact = false,
}: {
  item: HostItem;
  open: Navigation['open'];
  compact?: boolean;
}) {
  const state = itemState(item);
  const pr = item.kind === 'pr';
  return (
    <button
      type="button"
      className={styles.item}
      title={`${item.title || item.url} · ${stateLabels[state]}`}
      onClick={() => open(item.url)}
    >
      <span data-state={state}>
        <Icon name={pr ? 'pullRequest' : 'issue'} size={13} />
        {pr ? 'PR' : 'Issue'} #{item.number}
      </span>
      {!compact && <span className={styles.title}>{item.title || item.url}</span>}
      {(!compact || state === 'draft') && <small>{stateLabels[state]}</small>}
    </button>
  );
}

function Source({
  items,
  title,
  id,
  showSession,
  open,
  grouped,
}: Navigation & { items: HostItem[]; title: string; id: string; grouped: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const collapsible = grouped && items.length > 1;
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
        items.map((item) => (
          <Item key={item.key} item={item} compact={grouped && !collapsible} open={open} />
        ))}
    </div>
  );
}

export function Repositories({
  items,
  sessionId,
  open,
  showSession,
}: Navigation & { items: HostItem[]; sessionId: string }) {
  const { data: sessions } = useSessions();
  const titles = new Map(sessions?.map((s) => [s.id, s.title]));
  const [filter, setFilter] = useState<'all' | 'pr' | 'issue'>('all');
  const list = useRef<HTMLDivElement>(null);
  useArrowList(list, { items: 'button', rows: true });
  const names = repositoryNames(items);
  const repos = Map.groupBy(items, repositoryId);
  const multiple = sessionGroups(items, sessionId, titles).some(
    (group) => group.sessionId !== sessionId,
  );
  const shown = filterItems(items, filter);
  return (
    <div className={styles.panel}>
      <ChipRow>
        {(['all', 'pr', 'issue'] as const).map((kind) => (
          <Chip key={kind} pressed={kind === filter} onClick={() => setFilter(kind)}>
            {filterLabels[kind]}
          </Chip>
        ))}
      </ChipRow>
      <div ref={list} className={styles.results}>
        {!shown.length && <p>Nothing here for this filter.</p>}
        {Array.from(Map.groupBy(shown, repositoryId), ([repo, rows]) => {
          const bases = new Set(
            repos
              .get(repo)
              ?.map((item) => item.pullRequest?.baseRefName)
              .filter(Boolean),
          );
          const groups = sessionGroups(rows, sessionId, titles);
          const base = bases.size === 1 ? [...bases][0] : null;
          return (
            <section key={repo} aria-label={names.get(repo)}>
              <div className={styles.line}>
                <code>{names.get(repo)}</code>
                {base && (
                  <small>
                    <Icon name="branch" size={13} /> Base branch · {base}
                  </small>
                )}
              </div>
              {filter === 'all' && (
                <small>
                  {multiple && plural(groups.length, 'session') + ' · '}
                  {counts(rows)}
                </small>
              )}
              {groups.map((group) => {
                const id = group.sessionId;
                const title =
                  titles.get(id) ?? (id === sessionId ? 'This session' : 'No linked session');
                if (filter === 'all')
                  return (
                    <Source
                      key={id}
                      grouped={multiple}
                      id={id}
                      title={title}
                      items={group.items}
                      open={open}
                      showSession={id !== sessionId && titles.has(id) ? showSession : undefined}
                    />
                  );
                return group.items.map((item) => (
                  <div key={item.key}>
                    <Item item={item} open={open} />
                    {multiple && <small>{title}</small>}
                  </div>
                ));
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
