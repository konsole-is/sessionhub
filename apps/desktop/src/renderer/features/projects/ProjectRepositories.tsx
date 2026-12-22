import { useState, type ReactNode } from 'react';
import type { HostItem, Session } from '@sessionhub/protocol';
import { Icon } from '../../components/Icon.tsx';
import { itemState, stateLabels } from '../git/git.ts';
import { RepositorySession } from '../terminal/RepositorySession.tsx';
import styles from './ProjectDiscussion.module.css';

type Repository = {
  name: string;
  path: string;
  slug?: string;
  base: string;
};

export function ProjectSessionLink({
  title,
  owner,
  onOpen,
}: {
  title: string;
  owner: string;
  onOpen: () => void;
}) {
  const mine = owner === 'You';
  return (
    <button
      type="button"
      className={styles.sessionLink}
      data-phase-control
      title={mine ? 'Open your session' : 'Open ' + owner + '’s session in read-only mode'}
      onClick={onOpen}
    >
      <span aria-hidden className={styles.avatar} data-owner={owner}>
        {owner[0]}
      </span>
      <span>{title}</span>
      {!mine && <small>Read only</small>}
    </button>
  );
}

type RepositoryProps = {
  repositories: Repository[];
  git?: {
    items: HostItem[];
    draftReasons?: ReadonlyMap<string, ReactNode>;
    open: (item: HostItem) => void;
  };
  filter?: string;
  singleSession?: boolean;
  sessions: (Pick<Session, 'id' | 'title' | 'cwd'> & { owner: string })[];
  onSelect: (id: string) => void;
};

export function ProjectRepositories(props: RepositoryProps) {
  return (
    <aside className={styles.repositories + ' ' + styles.stickyPanel} aria-label="Repositories">
      <h3>Repositories</h3>
      <RepositoryRows {...props} />
    </aside>
  );
}

function itemCounts(items: HostItem[]) {
  const prs = items.filter((item) => item.kind === 'pr').length;
  const issues = items.length - prs;
  return [
    prs && (prs === 1 ? '1 PR' : prs + ' PRs'),
    issues && (issues === 1 ? '1 issue' : issues + ' issues'),
  ]
    .filter(Boolean)
    .join(' · ');
}

function SessionRow({
  session,
  items,
  onSelect,
  git,
}: {
  session?: RepositoryProps['sessions'][number];
  items: HostItem[];
  onSelect: RepositoryProps['onSelect'];
  git: RepositoryProps['git'];
}) {
  const [expanded, toggle] = useState(false);
  return (
    <div className={styles.repoSession}>
      {session ? (
        <ProjectSessionLink
          title={session.title}
          owner={session.owner}
          onOpen={() => onSelect(session.id)}
        />
      ) : (
        <small>No linked session</small>
      )}
      {items.length === 1 && <ItemLink item={items[0]!} compact git={git} />}
      {items.length > 1 && (
        <button
          className={styles.expandItems}
          aria-expanded={expanded}
          onClick={() => toggle(!expanded)}
        >
          {itemCounts(items)} <span aria-hidden>{expanded ? '▾' : '▸'}</span>
        </button>
      )}
      {expanded && items.length > 1 && (
        <div className={styles.ownedItems}>
          {items.map((item) => (
            <ItemLink key={item.key} item={item} git={git} />
          ))}
        </div>
      )}
    </div>
  );
}

function ItemLink({
  item,
  compact = false,
  git,
}: {
  item: HostItem;
  compact?: boolean;
  git: RepositoryProps['git'];
}) {
  const state = itemState(item);
  const [expanded, toggle] = useState(false);
  const draft = state === 'draft';
  const label = item.kind === 'pr' ? 'PR' : 'Issue';
  return (
    <>
      <div className={styles.itemRow} data-compact={compact || undefined}>
        <button
          type="button"
          className={styles.gitLink}
          data-state={state}
          title={item.title + ' · ' + stateLabels[state]}
          onClick={() => git?.open(item)}
        >
          <span>
            <Icon name={item.kind === 'pr' ? 'pullRequest' : 'issue'} size={13} />
            {label} #{item.number}
          </span>
          {!compact && <span>{item.title}</span>}
          {!compact && !draft && <small>{stateLabels[state]}</small>}
        </button>
        {draft && (
          <button
            type="button"
            className={styles.draft}
            aria-expanded={expanded}
            aria-description={'Why PR #' + item.number + ' is a draft'}
            onClick={() => toggle(!expanded)}
          >
            Draft
          </button>
        )}
      </div>
      {draft && expanded && (
        <div className={styles.draftReason}>
          {git?.draftReasons?.get(item.url) ?? 'No reason recorded.'}
        </div>
      )}
    </>
  );
}

export function RepositoryRows({
  repositories,
  sessions,
  onSelect,
  git,
  filter = 'All',
  singleSession,
}: RepositoryProps) {
  const kind = filter === 'Pull requests' ? 'pr' : filter === 'Issues' ? 'issue' : null;
  return (
    <>
      {repositories.map((repo) => {
        const items = (git?.items ?? []).filter(
          (item) => item.repo === repo.slug && (!kind || item.kind === kind),
        );
        const working = sessions.filter(
          (s) => s.cwd === repo.path || items.some((item) => item.ownerSessionId === s.id),
        );
        if (kind && !items.length) return null;
        const unassigned = items.filter(
          (item) => !working.some((s) => s.id === item.ownerSessionId),
        );
        return (
          <section key={repo.path} className={styles.repo} aria-label={repo.name}>
            <div className={styles.between}>
              <code title={repo.path}>{repo.name}</code>
              <small className={styles.line}>
                <Icon name="branch" size={13} />
                Base branch · {repo.base}
              </small>
            </div>
            {!kind && (
              <small>
                {[
                  !singleSession &&
                    working.length + ' ' + (working.length === 1 ? 'session' : 'sessions'),
                  itemCounts(items),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            )}
            {singleSession || kind ? (
              items.map((item) => {
                const source = working.find((session) => session.id === item.ownerSessionId);
                return (
                  <div key={item.key} className={styles.filteredItem}>
                    <ItemLink item={item} git={git} />
                    {!singleSession && (
                      <RepositorySession
                        title={source?.title}
                        onOpen={source && (() => onSelect(source.id))}
                      />
                    )}
                  </div>
                );
              })
            ) : (
              <>
                {working.map((session) => (
                  <SessionRow
                    key={session.id}
                    session={session}
                    items={items.filter((item) => item.ownerSessionId === session.id)}
                    git={git}
                    onSelect={onSelect}
                  />
                ))}
                {unassigned.length > 0 && (
                  <SessionRow items={unassigned} git={git} onSelect={onSelect} />
                )}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
