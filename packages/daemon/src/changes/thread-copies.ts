import type { Thread } from '@sessionhub/protocol';
import type { Store } from '../store/store.ts';

/** True when the agent of a session runs, so that a comment typed into it arrives. */
export type AgentRunning = (sessionId: string) => boolean;

/**
 * The copy of one GitHub review thread that a reply from the view of `viewerId` goes to:
 * the viewer's own copy when the viewer's agent runs, else the copy whose agent wrote
 * last when that agent runs, else the first copy whose agent runs. Null when no agent
 * with a copy runs.
 */
export function replyCopy(
  copies: Thread[],
  viewerId: string,
  running: AgentRunning,
): Thread | null {
  const live = copies.filter((copy) => running(copy.sessionId));
  const own = live.find((copy) => copy.sessionId === viewerId);
  if (own) return own;
  const lastAgentAt = (copy: Thread) =>
    copy.messages.findLast((message) => message.author === 'agent')?.at ?? -1;
  const byAgent = copies.reduce<Thread | null>(
    (best, copy) =>
      lastAgentAt(copy) >= 0 && (!best || lastAgentAt(copy) > lastAgentAt(best)) ? copy : best,
    null,
  );
  if (byAgent && live.includes(byAgent)) return byAgent;
  return live[0] ?? null;
}

/**
 * Shows each GitHub review thread once, because each session that tracks the pull request
 * holds its own copy. The merged thread has the messages written here in every copy, and
 * each GitHub comment once, in time order. It keeps the id of the oldest copy, so its id
 * does not change while sessions start and stop. `firstReply` tells whether a reply now
 * would be the first that its copy gets, as `replyCopy` picks the copy.
 */
export function mergeGithubCopies(
  store: Store,
  threads: Thread[],
  viewerId: string,
  running: AgentRunning,
): Thread[] {
  const copiesOf = Map.groupBy(
    threads.filter((thread) => thread.github),
    (thread) => thread.github!.threadId,
  );
  const githubIds = store.githubIdsOf([...copiesOf.values()].flat().map((thread) => thread.id));
  const merged = new Map<string, Thread>();
  for (const [key, copies] of copiesOf) {
    const oldest = copies.reduce((a, b) => (b.id < a.id ? b : a));
    const target =
      replyCopy(copies, viewerId, running) ??
      copies.find((copy) => copy.sessionId === viewerId) ??
      oldest;
    const all = copies.flatMap((copy) => copy.messages);
    const written = all.filter((message) => message.author !== 'github');
    // A posted message and the copy of it that a poll mirrored show once, as written here.
    const shown = new Set(written.map((message) => githubIds.get(message.id)));
    const mirrored = all.filter((message) => {
      if (message.author !== 'github') return false;
      const id = githubIds.get(message.id);
      if (shown.has(id)) return false;
      shown.add(id);
      return true;
    });
    const messages = [...written, ...mirrored].sort((a, b) => a.at - b.at || a.id - b.id);
    const firstReply = !target.messages.some((message) => message.author === 'you');
    merged.set(key, { ...oldest, messages, firstReply });
  }
  return threads.flatMap((thread) => {
    if (!thread.github) return [thread];
    const result = merged.get(thread.github.threadId);
    merged.delete(thread.github.threadId);
    return result ? [result] : [];
  });
}
