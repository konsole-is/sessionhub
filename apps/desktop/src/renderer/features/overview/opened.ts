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

export function markArtifactOpened(
  asked: ArtifactRequest | null | undefined,
  ...targets: number[]
) {
  if (!asked) return;
  const key = openedKey(asked);
  const [requestId, ...ids] = (localStorage.getItem(key) ?? '').split(',').map(Number);
  const opened = requestId === asked.id ? ids : [];
  const added = targets.filter((id) => asked.artifactIds.includes(id) && !opened.includes(id));
  if (!added.length) return;
  localStorage.setItem(key, [asked.id, ...opened, ...added].join(','));
  for (const listener of listeners) listener();
}

export function useOpenedArtifacts(asked: ArtifactRequest | null) {
  const stored = useSyncExternalStore(subscribeOpened, () =>
    asked ? localStorage.getItem(openedKey(asked)) : null,
  );
  const [requestId, ...ids] = (stored ?? '').split(',').map(Number);
  return {
    opened: requestId === asked?.id ? ids : [],
    markOpened: (...ids: number[]) => markArtifactOpened(asked, ...ids),
  };
}
