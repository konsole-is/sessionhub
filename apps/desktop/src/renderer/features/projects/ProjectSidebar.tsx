import type { ReactNode } from 'react';
import type { HostItem, ProjectRepository } from '@sessionhub/protocol';
import { useProjectGit } from '../../api/queries.ts';
import { bridge } from '../../api/bridge.ts';
import { phaseLinkContext } from '../overview/Phases.tsx';
import { SidePanel } from '../terminal/SideColumn.tsx';
import { Repositories } from '../terminal/Repositories.tsx';
import { ProjectArtifacts } from './ProjectArtifacts.tsx';
import type { ProjectContext } from './ProjectLinks.tsx';
import styles from './ProjectReview.module.css';

/**
 * The pull requests and issues of the project. `open` shows one in the Git tab of its session.
 * One that only sessions of `archivedIds` have opens in the browser instead.
 */
export function useProjectItems(
  sessionIds: string[],
  archivedIds: string[],
  open?: (id: string, url: string) => void,
) {
  const all = [...sessionIds, ...archivedIds];
  const results = useProjectGit(all);
  const members = new Set(all);
  const archived = new Set(archivedIds);
  const items = new Map<string, HostItem>();
  for (const result of results) {
    for (const item of result.data?.items ?? []) {
      const source = members.has(item.ownerSessionId)
        ? item.ownerSessionId
        : item.sessionIds.find((id) => members.has(id));
      if (!source) continue;
      const existing = items.get(item.url);
      if (
        existing &&
        ((archived.has(source) && !archived.has(existing.ownerSessionId)) ||
          (existing.fetchedAt ?? 0) >= (item.fetchedAt ?? 0))
      )
        continue;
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
        if (!item) return;
        if (archived.has(item.ownerSessionId)) void bridge().openUrl(url);
        else open(item.ownerSessionId, url);
      }
    : undefined;
  return {
    items: list,
    links: {
      ...phaseLinkContext([], list, { onOpenGitItem }),
      gitUrls: new Set(
        list.filter((item) => !archived.has(item.ownerSessionId)).map((item) => item.url),
      ),
      gitRepositories: new Map(list.map((item) => [item.url, item.repo.split('/').at(-1)!])),
    },
  };
}

export function ProjectRepos({
  repositories,
  git,
  onOpenSession,
}: {
  repositories: ProjectRepository[];
  git: ReturnType<typeof useProjectItems>;
  onOpenSession: (id: string) => void;
}) {
  if (!git.items.length && !repositories.length)
    return (
      <p className={styles.label}>
        A repository shows here when a session of the project works in it.
      </p>
    );
  return (
    <Repositories
      sessionId={null}
      checkouts={repositories}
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
    />
  );
}

type Primary = 'repositories' | 'impact' | 'references';
export type ProjectSide = Primary | 'plan' | 'artifacts' | 'activity';
export function ProjectSidebar({
  width,
  minimized,
  primary,
  context,
  side,
  onSide,
  plan,
  children,
}: {
  width: number;
  minimized?: boolean;
  primary: Primary;
  context: ProjectContext;
  side: ProjectSide;
  onSide: (side: ProjectSide) => void;
  /** Left out where the page itself shows the plan. */
  plan?: ReactNode;
  children: ReactNode;
}) {
  const count = new Set(context.design.files.map((f) => f.id)).size;
  return (
    <SidePanel<ProjectSide>
      style={{ flexGrow: width }}
      {...(minimized ? { minimized } : {})}
      sides={[primary, ...(plan ? (['plan'] as const) : []), 'artifacts', 'activity']}
      side={side}
      counts={{ artifacts: count }}
      onSide={onSide}
    >
      {side === 'artifacts' ? (
        <ProjectArtifacts context={context} />
      ) : side === 'activity' ? (
        <Activity context={context} />
      ) : side === 'plan' ? (
        plan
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
