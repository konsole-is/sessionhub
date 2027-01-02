import { useState } from 'react';
import type { ProjectDecision } from '@sessionhub/protocol';

const KEY = 'sessionhub.openedDecisions';

/** The latest revision that the owner opened, by the id of the decision. */
type Opened = Record<string, number>;

export type ReviewTag = 'New' | 'To review' | 'Agent reviewing';

/** What a decision asks of the owner, given the latest revision that they opened. */
export function reviewTag(
  { status, revision, reviewing }: Pick<ProjectDecision, 'status' | 'revision' | 'reviewing'>,
  opened = 0,
): ReviewTag | null {
  if (status !== 'pending') return null;
  if (reviewing) return 'Agent reviewing';
  return revision > opened ? 'New' : 'To review';
}

function readAll(): Record<string, Opened> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return saved && typeof saved === 'object' ? (saved as Record<string, Opened>) : {};
  } catch {
    return {};
  }
}

/** The opened revisions of the waiting decisions of a project. They stay after a restart of the app. */
export function useOpenedRevisions(projectId: string) {
  const [opened, setOpened] = useState<Opened>(() => readAll()[projectId] ?? {});
  /** Drops each decision that no longer waits, so that the saved list stays short. */
  const markOpened = (id: string, revision: number, decisions: ProjectDecision[]) => {
    if (revision <= (opened[id] ?? 0)) return;
    const waiting = decisions.filter((d) => d.status === 'pending').map((d) => d.id);
    if (!waiting.includes(id)) return;
    const next = Object.fromEntries(
      waiting.flatMap((other) => (opened[other] ? [[other, opened[other]]] : [])),
    );
    next[id] = revision;
    setOpened(next);
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [projectId]: next }));
  };
  return { openedRevisions: opened, markOpened };
}
