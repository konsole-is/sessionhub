import { useMemo, useSyncExternalStore } from 'react';

/*
 * The fold state of each project group and of its Stopped group, kept in localStorage so that
 * it survives a restart of the app. A project starts open and its Stopped group folded.
 */

const projectKey = (projectId: string) => `sidebar.project.${projectId}`;
const stoppedKey = (projectId: string) => `sidebar.project.${projectId}.stopped`;

const listeners = new Set<() => void>();

function readFolded(key: string, byDefault: boolean): boolean {
  const stored = localStorage.getItem(key);
  return stored === null ? byDefault : stored === 'folded';
}

// A new reader after each toggle, so that every hook renders again and its memos run again.
let reader = { folded: readFolded };

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function toggle(key: string, byDefault: boolean) {
  localStorage.setItem(key, readFolded(key, byDefault) ? 'open' : 'folded');
  reader = { folded: readFolded };
  for (const listener of listeners) listener();
}

export interface ProjectFolds {
  projectFolded: (projectId: string) => boolean;
  stoppedFolded: (projectId: string) => boolean;
  toggleProject: (projectId: string) => void;
  toggleStopped: (projectId: string) => void;
}

/** The fold state of the project groups. Every component that uses it sees each toggle. */
export function useProjectFolds(): ProjectFolds {
  const current = useSyncExternalStore(subscribe, () => reader);
  return useMemo(
    () => ({
      projectFolded: (projectId) => current.folded(projectKey(projectId), false),
      stoppedFolded: (projectId) => current.folded(stoppedKey(projectId), true),
      toggleProject: (projectId) => toggle(projectKey(projectId), false),
      toggleStopped: (projectId) => toggle(stoppedKey(projectId), true),
    }),
    [current],
  );
}
