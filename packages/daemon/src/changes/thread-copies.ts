import type { Thread } from '@sessionhub/protocol';
import type { SessionRecord, Store } from '../store/store.ts';

/** True for a session that runs in sessionhub, so that a comment can reach its agent. */
export function takesReplies(session: SessionRecord | null): boolean {
  return (
    session !== null &&
    !session.outside &&
    session.state !== 'ended' &&
    session.state !== 'archived'
  );
}

/**
 * The copy of one GitHub review thread that a reply from the view of `viewerId` goes to:
 * the viewer's own copy when the viewer runs, else the copy whose agent wrote last when
 * its session runs, else the first copy of a running session. Null when no session with
 * a copy runs.
 */
export function replyCopy(store: Store, copies: Thread[], viewerId: string): Thread | null {
  const running = copies.filter((copy) => takesReplies(store.getSession(copy.sessionId)));
  const own = running.find((copy) => copy.sessionId === viewerId);
  if (own) return own;
  const lastAgentAt = (copy: Thread) =>
    copy.messages.findLast((message) => message.author === 'agent')?.at ?? -1;
  const byAgent = copies.reduce<Thread | null>(
    (best, copy) =>
      lastAgentAt(copy) >= 0 && (!best || lastAgentAt(copy) > lastAgentAt(best)) ? copy : best,
    null,
  );
  if (byAgent && running.includes(byAgent)) return byAgent;
  return running[0] ?? null;
}

/**
 * Shows each GitHub review thread once, because each session that tracks the pull request
 * holds its own copy. The merged thread has the messages written here in every copy, and
 * each GitHub comment once, in time order. It takes the id and session of the copy that a
 * reply goes to, as `replyCopy` picks it, or of the viewer's own copy when none runs.
 */
export function mergeGithubCopies(store: Store, threads: Thread[], viewerId: string): Thread[] {
  const copiesOf = Map.groupBy(
    threads.filter((thread) => thread.github),
    (thread) => thread.github!.threadId,
  );
  const githubIds = store.githubIdsOf([...copiesOf.values()].flat().map((thread) => thread.id));
  const merged = new Map<string, Thread>();
  for (const [key, copies] of copiesOf) {
    const target =
      replyCopy(store, copies, viewerId) ??
      copies.find((copy) => copy.sessionId === viewerId) ??
      copies[0]!;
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
    merged.set(key, { ...target, messages });
  }
  return threads.flatMap((thread) => {
    if (!thread.github) return [thread];
    const result = merged.get(thread.github.threadId);
    merged.delete(thread.github.threadId);
    return result ? [result] : [];
  });
}
