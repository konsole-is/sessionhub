import { useSyncExternalStore } from 'react';
import type { ArtifactRequest } from '@sessionhub/protocol';

const openedKey = (asked: ArtifactRequest) => 'sessionhub.openedArtifacts.' + asked.sessionId;
const listeners = new Set<() => void>();
function subscribeOpened(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function markArtifactOpened(asked: ArtifactRequest | null | undefined, id: number) {
  if (!asked?.artifactIds.includes(id)) return;
  const key = openedKey(asked);
  const [requestId, ...ids] = (localStorage.getItem(key) ?? '').split(',').map(Number);
  const opened = requestId === asked.id ? ids : [];
  if (opened.includes(id)) return;
  localStorage.setItem(key, [asked.id, ...opened, id].join(','));
  for (const listener of listeners) listener();
}

export function useOpenedArtifacts(asked: ArtifactRequest | null) {
  const stored = useSyncExternalStore(subscribeOpened, () =>
    asked ? localStorage.getItem(openedKey(asked)) : null,
  );
  const [requestId, ...ids] = (stored ?? '').split(',').map(Number);
  return {
    opened: requestId === asked?.id ? ids : [],
    markOpened: (id: number) => markArtifactOpened(asked, id),
  };
}
