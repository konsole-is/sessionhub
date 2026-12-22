import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { HostItem, Session } from '@sessionhub/protocol';
import { Icon } from '../../components/Icon.tsx';
import { useArrowList } from '../../keys/useArrowList.ts';
import { Button } from '../../components/Button.tsx';
import { FilterMenu } from '../../components/FilterMenu.tsx';
import { Chip, ChipRow } from '../../components/Chip.tsx';
import { MergePrerequisite, type MergeRequirement } from './MergePrerequisite.tsx';
import { GitItem } from '../git/GitItem.tsx';
import type { ConversationFilter } from '../git/conversation.ts';
import { itemState, stateLabels, type ItemTab } from '../git/git.ts';
import { useDetailKeys } from './ProjectFilePage.tsx';
import styles from './ProjectGitPage.module.css';

export function ProjectGitPage({
  name,
  initial,
  items,
  sessions,
  onClose,
  onSession,
  requirement,
  draftReasons,
}: {
  name: string;
  initial: HostItem;
  requirement?: MergeRequirement;
  draftReasons?: ReadonlyMap<string, ReactNode>;
  items: HostItem[];
  sessions: Pick<Session, 'id' | 'title'>[];
  onClose: () => void;
  onSession?: (id: string) => void;
}) {
  const [sessionFirst, groupBySession] = useState(true);
  const rows = useRef<HTMLDivElement>(null);
  useArrowList(rows, { items: 'button' });
  const [repo, setRepo] = useState<string | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [kind, setKind] = useState<HostItem['kind'] | null>(null);
  const [key, chooseItem] = useState(initial.key);
  const [chosen, selectTab] = useState<ItemTab>('summary');
  const [filter, setFilter] = useState<ConversationFilter>('all');
  function select(next: string) {
    chooseItem(next);
    selectTab('summary');
    setFilter('all');
  }
  const scroll = useDetailKeys(onClose);
  const owners = new Map(sessions.map((s) => [s.id, s]));
  const ownerId = (item: HostItem) =>
    owners.has(item.ownerSessionId) ? item.ownerSessionId : 'unlinked';
  const bySession = (item: HostItem) => !session || ownerId(item) === session;
  const byRepo = (item: HostItem) => !repo || item.repo === repo;
  const byKind = items.filter((item) => !kind || item.kind === kind);
  const matching = byKind.filter((item) => bySession(item) && byRepo(item));
  const selected = matching.find((item) => item.key === key) ?? matching[0];
  const owner = selected && owners.get(selected.ownerSessionId);
  const repos = [...new Set(items.map((item) => item.repo))];
  const ids = [...new Set(items.map(ownerId))];
  const sessionTitle = (id: string) => owners.get(id)?.title ?? 'No linked session';
  const repoId = (item: HostItem) => item.repo;
  const repoTitle = (id: string) => id.split('/').at(-1)!;
  const outer = sessionFirst ? ownerId : repoId;
  const inner = sessionFirst ? repoId : ownerId;
  const groups = Map.groupBy(matching, outer);
  const repoScope = byKind.filter(bySession);
  const sessionScope = byKind.filter(byRepo);
  useLayoutEffect(() => {
    const list = rows.current;
    if (list && list.scrollHeight > list.clientHeight) {
      list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [selected, sessionFirst]);
  function reset() {
    setKind(null);
    setRepo(null);
    setSession(null);
  }
  return (
    <main className={styles.page} aria-label="Git">
      <header>
        <span>{name} / Git</span>
        <Button
          size="sm"
          shortcut="Esc"
          onClick={onClose}
          aria-keyshortcuts="Escape Shift+Backspace"
        >
          Back
        </Button>
      </header>
      <div className={styles.columns} ref={scroll} tabIndex={-1}>
        <nav aria-label="Pull requests and issues">
          <ChipRow>
            <Chip pressed={!kind} onClick={() => setKind(null)}>
              All
            </Chip>
            <Chip pressed={kind === 'pr'} onClick={() => setKind('pr')}>
              Pull requests
            </Chip>
            <Chip pressed={kind === 'issue'} onClick={() => setKind('issue')}>
              Issues
            </Chip>
          </ChipRow>
          <div className={styles.menus}>
            {repos.length > 1 && (
              <FilterMenu
                label="Repository"
                title="Filter by repository"
                value={repo}
                onChange={setRepo}
                options={[
                  { id: null, label: 'All repositories', count: repoScope.length },
                  ...repos.map((id) => ({
                    id,
                    label: id.split('/').at(-1)!,
                    count: repoScope.filter((item) => item.repo === id).length,
                  })),
                ]}
              />
            )}
            {ids.length > 1 && (
              <FilterMenu
                label="Session"
                title="Filter by session"
                value={session}
                onChange={setSession}
                options={[
                  { id: null, label: 'All sessions', count: sessionScope.length },
                  ...ids.map((id) => ({
                    id,
                    label: sessionTitle(id),
                    count: sessionScope.filter((item) => ownerId(item) === id).length,
                  })),
                ]}
              />
            )}
          </div>
          {ids.length > 1 && repos.length > 1 && (
            <div className={styles.grouping} role="group" aria-label="Group by">
              Group by
              <button
                type="button"
                aria-pressed={sessionFirst}
                onClick={() => groupBySession(true)}
              >
                Session
              </button>
              <button
                type="button"
                aria-pressed={!sessionFirst}
                onClick={() => groupBySession(false)}
              >
                Repository
              </button>
            </div>
          )}
          <div className={styles.count}>
            {matching.length} {matching.length === 1 ? 'item' : 'items'}
            {(kind || repo || session) && <button onClick={reset}>Clear filters</button>}
          </div>
          <div ref={rows} className={styles.results}>
            {Array.from(groups, ([id, group]) => {
              const title = sessionFirst ? sessionTitle(id) : repoTitle(id);
              return (
                <section key={id} aria-label={title} className={styles.group}>
                  {ids.length > 1 && (
                    <h3>
                      {title}
                      <small>{group.length}</small>
                    </h3>
                  )}
                  {Array.from(Map.groupBy(group, inner), ([subId, entries]) => {
                    const subTitle = sessionFirst ? repoTitle(subId) : sessionTitle(subId);
                    return (
                      <section key={subId} aria-label={subTitle}>
                        <h4>{subTitle}</h4>
                        {entries.map((item) => (
                          <button
                            type="button"
                            className={styles.row}
                            key={item.key}
                            aria-current={item === selected}
                            onClick={() => select(item.key)}
                          >
                            <span data-state={itemState(item)} title={stateLabels[itemState(item)]}>
                              <Icon name={item.kind === 'pr' ? 'pullRequest' : 'issue'} size={13} />
                              {item.kind === 'pr' ? 'PR' : 'Issue'} #{item.number}
                            </span>
                            <span>{item.title}</span>
                          </button>
                        ))}
                      </section>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </nav>
        <div className={styles.detail} key={selected?.key}>
          {selected ? (
            <GitItem
              key={selected.key}
              item={selected}
              agent={undefined}
              initialEntryId={null}
              chosen={chosen}
              conversationFilter={filter}
              onTab={(tab, mode) => {
                selectTab(tab);
                if (mode) setFilter(mode);
              }}
              onFilter={setFilter}
              stateDetails={
                requirement && selected.key === requirement.pullRequest.key ? (
                  <MergePrerequisite
                    requirement={requirement}
                    showUpstream={(key) => {
                      reset();
                      select(key);
                    }}
                  />
                ) : (
                  draftReasons?.get(selected.url)
                )
              }
              items={items}
              threads={[]}
              sessionId={selected.ownerSessionId}
              source={ids.length > 1 && owner ? { id: owner.id, title: owner.title } : null}
              {...(owner && onSession ? { onShowSession: onSession } : {})}
              onOpenItem={(next) => {
                reset();
                select(next);
              }}
            />
          ) : (
            <p>No pull requests or issues match these filters.</p>
          )}
        </div>
      </div>
    </main>
  );
}
