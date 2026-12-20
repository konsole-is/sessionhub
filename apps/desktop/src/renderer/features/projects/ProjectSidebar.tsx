import { useState, type ReactNode } from 'react';
import type { HostItem, ProjectRepository, Session } from '@sessionhub/protocol';
import { useProjectGit } from '../../api/queries.ts';
import { bridge } from '../../api/bridge.ts';
import { phaseLinkContext } from '../overview/Phases.tsx';
import { SidePanel } from '../terminal/SideColumn.tsx';
import {
  Repositories,
  RepositoryChoices,
  type RepositorySelection,
} from '../terminal/Repositories.tsx';
import { ProjectArtifacts } from './ProjectArtifacts.tsx';
import type { ProjectContext } from './ProjectLinks.tsx';
import view from './ProjectView.module.css';
import styles from './ProjectReview.module.css';

export function useProjectItems(sessionIds: string[], open?: (id: string, url: string) => void) {
  const results = useProjectGit(sessionIds);
  const members = new Set(sessionIds);
  const items = new Map<string, HostItem>();
  for (const result of results) {
    for (const item of result.data?.items ?? []) {
      const source = members.has(item.ownerSessionId)
        ? item.ownerSessionId
        : item.sessionIds.find((id) => members.has(id));
      if (!source) continue;
      const existing = items.get(item.url);
      if (existing && (existing.fetchedAt ?? 0) >= (item.fetchedAt ?? 0)) continue;
      items.set(
        item.url,
        source === item.ownerSessionId ? item : { ...item, ownerSessionId: source },
      );
    }
  }
  const list = [...items.values()];
  const onOpenGitItem = open
    ? (url: string) => {
        const item = items.get(url);
        if (item) open(item.ownerSessionId, url);
      }
    : undefined;
  return {
    items: list,
    links: {
      ...phaseLinkContext([], list, { onOpenGitItem }),
      gitRepositories: new Map(list.map((item) => [item.url, item.repo.split('/').at(-1)!])),
    },
  };
}

export function ProjectRepos({
  repositories,
  sessions,
  git,
  onOpenSession,
}: {
  repositories: ProjectRepository[];
  sessions: Session[];
  git: ReturnType<typeof useProjectItems>;
  onOpenSession: (id: string) => void;
}) {
  const selection = useState<RepositorySelection>({ filter: 'all', expanded: [] });
  const ambiguous = (name: string) => repositories.filter((r) => r.name === name).length > 1;
  const unlisted = repositories.filter(
    (r) => ambiguous(r.name) || !git.items.some((item) => item.repo.split('/').at(-1) === r.name),
  );
  const local = unlisted.length ? (
    <ul className={view.repositories}>
      {unlisted.map((r) => (
        <li key={r.path} title={r.path}>
          <span className={view.repository}>{ambiguous(r.name) ? r.path : r.name}</span>
          {sessions
            .filter(
              (s) => s.cwd === r.path || (s.repository?.name === r.name && !ambiguous(r.name)),
            )
            .map((s) => (
              <button key={s.id} className={styles.link} onClick={() => onOpenSession(s.id)}>
                {s.title}
              </button>
            ))}
        </li>
      ))}
    </ul>
  ) : null;
  if (!git.items.length && !local)
    return (
      <p className={styles.label}>
        A repository shows here when a session of the project works in it.
      </p>
    );
  return (
    <RepositoryChoices.Provider value={selection}>
      <Repositories
        sessionId={null}
        items={git.items}
        artifacts={[]}
        open={git.links.onOpenGitItem}
        showSession={onOpenSession}
        visible
        asked={null}
        other={undefined}
        focus={null}
        onFocused={undefined}
        openArtifact={async (a) => {
          if (a.url) await bridge().openUrl(a.url);
        }}
        onOpenThreads={(url) => git.links.onOpenGitItem?.(url)}
      >
        {local}
      </Repositories>
    </RepositoryChoices.Provider>
  );
}

type Primary = 'repositories' | 'impact' | 'references';
export type ProjectSide = Primary | 'artifacts' | 'activity';
export function ProjectSidebar({
  width,
  primary,
  context,
  side,
  onSide,
  children,
}: {
  width: number;
  primary: Primary;
  context: ProjectContext;
  side: ProjectSide;
  onSide: (side: ProjectSide) => void;
  children: ReactNode;
}) {
  const count = new Set(context.design.files.map((f) => f.id)).size;
  return (
    <SidePanel<ProjectSide>
      style={{ flexGrow: width }}
      sides={[primary, 'artifacts', 'activity']}
      side={side}
      counts={{ artifacts: count }}
      onSide={onSide}
    >
      {side === 'artifacts' ? (
        <ProjectArtifacts context={context} />
      ) : side === 'activity' ? (
        <Activity context={context} />
      ) : (
        children
      )}
    </SidePanel>
  );
}

function Activity({ context: c }: { context: ProjectContext }) {
  const entries = [
    ...c.design.files.map((f) => ({
      at: f.at,
      label: f.name + ' · v' + f.version,
      source: 'Shared by ' + c.author(f),
      go: () => c.openFile(f),
    })),
    ...c.design.sections.map((s) => ({
      at: s.at,
      label: s.title + ' · v' + s.revision,
      source: 'Design · ' + c.author(s),
      go: () => c.openSection(s.id),
    })),
    ...c.design.decisions.flatMap((d) => {
      const go = () => c.openDecision(d);
      const label = d.id + ' · ' + d.proposal.title;
      return [
        { at: d.at, label, source: 'Proposal · ' + c.author(d), go },
        ...d.comments.map((comment) => ({
          at: comment.at,
          label: comment.text,
          source: label + ' · ' + c.author(comment),
          go,
        })),
        ...(d.outcome
          ? [
              {
                at: d.outcome.at,
                label,
                source: d.status === 'accepted' ? 'Accepted' : 'Rejected',
                go,
              },
            ]
          : []),
      ];
    }),
  ].sort((a, b) => b.at - a.at);
  if (!entries.length) return <p className={styles.label}>No project activity yet.</p>;
  return (
    <>
      {entries.map((entry, i) => (
        <div className={styles.item} key={i}>
          <div className={styles.label}>
            {entry.source} · {new Date(entry.at).toLocaleString()}
          </div>
          <button className={styles.link} onClick={entry.go}>
            {entry.label}
          </button>
        </div>
      ))}
    </>
  );
}
