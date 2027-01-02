import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type {
  GitAlert,
  ParamsOf,
  ProjectAlertItem,
  ResultOf,
  ReviewEntry,
  Session,
} from '@sessionhub/protocol';
import type { Notice, NoticeSource } from '../shared/bridge.ts';
import type { Alert } from './alerts.ts';
import { readLatest } from './read-latest.ts';

export function noticeSource(alert: Alert): NoticeSource {
  if ('projectId' in alert)
    return { kind: 'project', projectId: alert.projectId, item: alert.item };
  const { sessionId, tab, prompt, advice } = alert;
  if (alert.review) return { kind: 'review', sessionId, ...alert.review };
  return 'entry' in alert
    ? {
        kind: 'git',
        sessionId,
        key: alert.key,
        entry: alert.entry,
        ...(alert.entries ? { entries: alert.entries } : {}),
      }
    : {
        kind: 'session',
        sessionId,
        ...(tab ? { tab } : {}),
        ...(prompt ? { prompt } : {}),
        ...(advice ? { advice } : {}),
      };
}

export function isCurrentPopup(
  items: Notice[],
  id: string,
  popup: Pick<Notice, 'title' | 'body'>,
): boolean {
  return items.some(
    (n) => n.id === id && !n.read && n.title === popup.title && n.body === popup.body,
  );
}

function validEntry(entry: GitAlert['entry']): boolean {
  return (
    typeof entry?.id === 'string' &&
    ['comment', 'thread', 'review', 'conflict'].includes(entry.kind) &&
    (entry.threadId === null || typeof entry.threadId === 'string') &&
    (entry.question === undefined || typeof entry.question === 'string') &&
    (entry.askedAt === undefined || Number.isFinite(entry.askedAt))
  );
}

function validReviewEntry(entry: ReviewEntry): boolean {
  return entry?.kind === 'others' || (entry?.kind === 'sent' && typeof entry.id === 'string');
}

function validItem(item: ProjectAlertItem): boolean {
  if (item?.kind === 'planChange') return typeof item.changeId === 'string';
  if (item?.kind !== 'decision' && item?.kind !== 'answer') return false;
  return (
    typeof item.decisionId === 'string' &&
    (item.kind === 'answer' ? typeof item.commentId === 'string' : Number.isFinite(item.revision))
  );
}

function sameItem(a: ProjectAlertItem, b: ProjectAlertItem): boolean {
  if (a.kind === 'planChange') return b.kind === 'planChange' && a.changeId === b.changeId;
  if (a.kind === 'answer')
    return b.kind === 'answer' && a.decisionId === b.decisionId && a.commentId === b.commentId;
  return b.kind === 'decision' && a.decisionId === b.decisionId && a.revision === b.revision;
}

const isIds = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.every((id) => typeof id === 'string');

function validSource(source: NoticeSource | undefined): boolean {
  if (source?.kind === 'project')
    return typeof source.projectId === 'string' && validItem(source.item);
  if (typeof source?.sessionId !== 'string') return false;
  return (
    (source.kind === 'session' &&
      (source.tab === undefined || source.tab === 'reviews' || source.tab === 'changes')) ||
    (source.kind === 'review' &&
      Array.isArray(source.comments) &&
      (source.concerns === undefined
        ? source.comments.length > 0
        : isIds(source.concerns) && source.concerns.length > 0) &&
      source.comments.every(
        (each) => typeof each?.id === 'string' && validReviewEntry(each.entry),
      )) ||
    (source.kind === 'git' &&
      typeof source.key === 'string' &&
      validEntry(source.entry) &&
      (source.entries === undefined ||
        (Array.isArray(source.entries) && source.entries.every(validEntry))))
  );
}

function valid(n: Notice): boolean {
  return (
    validSource(n?.source) &&
    typeof n.id === 'string' &&
    typeof n.title === 'string' &&
    typeof n.body === 'string' &&
    Number.isFinite(n.at) &&
    typeof n.read === 'boolean'
  );
}

// Before askedAt, only the saved notification text identified a question.
function legacyQuestion(notice: Notice): boolean {
  const { source, title, body } = notice;
  return (
    source.kind === 'git' &&
    !source.entries &&
    source.entry.askedAt === undefined &&
    (title.endsWith(': the session asks you') ||
      (title.endsWith(' new entries wait for you') &&
        /^\d+ with a question of the session\.$/.test(body)))
  );
}

// Before the prompt flag, only the saved title and the missing tab identified a prompt.
function isPrompt({ source, title }: Notice): boolean {
  if (source.kind !== 'session') return false;
  return source.prompt === true || (source.tab === undefined && title.endsWith(' needs you'));
}

function supersede(
  notice: Notice,
  source: Extract<NoticeSource, { kind: 'git' }>,
  keep: (entry: GitAlert['entry']) => boolean,
): Notice {
  const entries = (source.entries ?? [source.entry]).filter(keep);
  if (!entries.length) return { ...notice, read: true };
  if (entries.length === (source.entries?.length ?? 1)) return notice;
  const questions = entries.filter((entry) => entry.askedAt !== undefined);
  const entry = questions[0] ?? entries[0]!;
  const { kind, sessionId, key } = source;
  const single = entries.length === 1;
  const title = single ? '1 entry waits for you' : `${entries.length} entries wait for you`;
  const body = questions.length
    ? `${questions.length} with a question of the session.`
    : 'In the Git tab.';
  return {
    ...notice,
    title: `${key}: ${single && questions.length ? 'the session asks you' : title}`,
    body: single ? (entry.question ?? body) : body,
    source: { kind, sessionId, key, entry, ...(single ? {} : { entries }) },
  };
}

export class Inbox {
  private items: Notice[] = [];

  private readonly file: string;
  private readonly changed: (items: Notice[]) => void;
  constructor(file: string, changed: (items: Notice[]) => void) {
    this.file = file;
    this.changed = changed;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) this.items = saved.filter(valid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error('Cannot load notifications', error);
    }
  }

  list() {
    return this.items;
  }

  receive(alert: Alert) {
    const notice: Notice = {
      id: randomUUID(),
      at: Date.now(),
      title: alert.title,
      body: alert.body,
      read: false,
      source: noticeSource(alert),
    };
    const { source } = notice;
    const questions =
      source.kind === 'git'
        ? (source.entries ?? [source.entry]).filter((entry) => entry.askedAt !== undefined)
        : [];
    const earlier = this.items.map((n) => {
      const prior = n.source;
      if (n.read || prior.kind !== 'git' || source.kind !== 'git' || prior.key !== source.key)
        return n;
      return supersede(
        n,
        prior,
        (entry) => !questions.some((q) => (q.threadId ?? q.id) === (entry.threadId ?? entry.id)),
      );
    });
    this.save([notice, ...earlier].slice(0, 500));
    return notice.id;
  }

  mark(ids: string[], read: boolean) {
    const chosen = new Set(ids);
    this.save(this.items.map((n) => (chosen.has(n.id) ? { ...n, read } : n)));
  }

  /**
   * Marks the prompts of agents as read once their session no longer needs the owner, such as
   * after an answer in the terminal.
   */
  async syncPrompts(read: () => Promise<Array<Pick<Session, 'id' | 'state'>>>) {
    const before = new Set(
      this.items.flatMap((notice) => (!notice.read && isPrompt(notice) ? notice.id : [])),
    );
    if (!before.size) return;
    const waiting = new Set(
      (await read()).flatMap(({ id, state }) => (state === 'needs_you' ? id : [])),
    );
    const over = this.items.filter(
      ({ id, source, read: isRead }) =>
        !isRead && source.kind === 'session' && before.has(id) && !waiting.has(source.sessionId),
    );
    if (over.length)
      this.mark(
        over.map(({ id }) => id),
        true,
      );
  }

  /**
   * Takes the comments that are no longer new, and the concerns that no longer need the owner,
   * out of the unread notices of review sessions. A notice about other advice than the one of now
   * becomes read.
   */
  async syncReviews(read: (sessionIds: string[]) => Promise<ResultOf<'reviews.newComments'>>) {
    const before = new Set<string>();
    const sessionIds = new Set<string>();
    for (const { id, source, read: isRead } of this.items) {
      if (isRead || !(source.kind === 'review' || (source.kind === 'session' && source.advice)))
        continue;
      before.add(id);
      sessionIds.add(source.sessionId);
    }
    if (!before.size) return;
    const found = await read([...sessionIds]);
    const waiting = new Map(found.map((each) => [each.sessionId, each]));
    const updated = this.items.map((notice) => {
      const { source } = notice;
      if (notice.read || !before.has(notice.id)) return notice;
      if (source.kind !== 'session' && source.kind !== 'review') return notice;
      const now = waiting.get(source.sessionId);
      if (!now) return notice;
      if (source.kind === 'session')
        return now.advice === undefined || now.advice === source.advice
          ? notice
          : { ...notice, read: true };
      const comments = source.comments.filter(({ id }) => now.ids.includes(id));
      const concerns = source.concerns?.filter((id) => now.concerns?.includes(id) ?? true);
      const saw = comments.length < source.comments.length;
      if ((saw && comments.length === 0) || concerns?.length === 0)
        return { ...notice, read: true };
      if (concerns)
        return saw || concerns.length < source.concerns!.length
          ? { ...notice, source: { ...source, comments, concerns } }
          : notice;
      if (!saw) return notice;
      const [label] = notice.title.split(': ');
      const count = comments.length === 1 ? '1 new comment' : `${comments.length} new comments`;
      return {
        ...notice,
        title: `${label}: ${count}`,
        body: 'In the Reviews tab.',
        source: { ...source, comments },
      };
    });
    if (updated.some((n, i) => n !== this.items[i])) this.save(updated);
  }

  /** Reconcile only the unread notices present at the start of this read. */
  async syncGit(read: (keys: string[]) => Promise<ResultOf<'git.waiting'>>) {
    const before = new Set<string>();
    const keys = new Set<string>();
    for (const { id, source, read } of this.items) {
      if (read || source.kind !== 'git') continue;
      before.add(id);
      keys.add(source.key);
    }
    if (!before.size) return;
    const items = new Map((await read([...keys])).map((item) => [item.key, item]));
    const updated = this.items.map((notice) => {
      const { source } = notice;
      if (notice.read || !before.has(notice.id) || source.kind !== 'git') return notice;
      const item = items.get(source.key);
      if (!item) return notice;
      const legacy = legacyQuestion(notice);
      return supersede(notice, source, (entry) => {
        // Before the first host read the daemon only knows local questions and discussions.
        if (item.offline && entry.askedAt === undefined && !legacy) return true;
        return item.waiting.some((pending) => {
          if ((pending.threadId ?? pending.id) !== (entry.threadId ?? entry.id)) return false;
          if (legacy) return pending.askedAt !== undefined;
          if (entry.askedAt !== undefined) return entry.askedAt === pending.askedAt;
          return entry.id === pending.id;
        });
      });
    });
    if (updated.some((n, i) => n !== this.items[i])) this.save(updated);
  }

  createProjectSync(
    read: (params: ParamsOf<'projects.waiting'>) => Promise<ResultOf<'projects.waiting'>>,
  ) {
    let recoveryPending = false;
    const sync = readLatest(async () => {
      const recoverReviews = recoveryPending;
      recoveryPending = false;
      try {
        await this.syncProjects(
          (projectIds) => read({ projectIds, recoverReviews }),
          recoverReviews,
        );
      } catch {
        recoveryPending ||= recoverReviews;
      }
    });
    return (reconnected = false) => {
      recoveryPending ||= reconnected;
      sync();
    };
  }

  /**
   * Marks resolved notices read. Recovery adds missed reviews on reconnect.
   * Notices that arrive during the read keep their state.
   */
  async syncProjects(
    read: (projectIds: string[]) => Promise<ResultOf<'projects.waiting'>>,
    recoverReviews = false,
  ) {
    const before = new Set<string>();
    const projectIds = new Set<string>();
    for (const { id, source, read: isRead } of this.items) {
      if (isRead || source.kind !== 'project') continue;
      before.add(id);
      projectIds.add(source.projectId);
    }
    if (!before.size && !recoverReviews) return;
    const found = await read([...projectIds]);
    for (const { returnedReviews } of found) {
      for (const alert of returnedReviews ?? []) {
        const known = this.items.some(
          ({ source }) =>
            source.kind === 'project' &&
            source.projectId === alert.projectId &&
            sameItem(source.item, alert.item),
        );
        if (!known) this.receive(alert);
      }
    }
    const waiting = new Map(found.map((each) => [each.projectId, each.waiting]));
    const over = this.items.filter(({ id, read, source }) => {
      if (read || !before.has(id) || source.kind !== 'project') return false;
      const items = waiting.get(source.projectId);
      return items !== undefined && !items.some((item) => sameItem(item, source.item));
    });
    if (over.length)
      this.mark(
        over.map(({ id }) => id),
        true,
      );
  }

  /** Pass the notices from before the request so replies that arrived during it stay unread. */
  markDiscussionRead(
    { key, ref, askedAt }: ParamsOf<'git.resolveDiscussion'>,
    before = this.items,
  ) {
    const unread = new Set(before.filter((notice) => !notice.read).map((notice) => notice.id));
    const updated = this.items.map((notice) => {
      const { source } = notice;
      if (notice.read || !unread.has(notice.id) || source.kind !== 'git' || source.key !== key)
        return notice;
      return supersede(notice, source, (entry) => {
        if ((entry.threadId ?? entry.id) !== ref) return true;
        if (askedAt === undefined) return false;
        if (entry.askedAt !== undefined) return entry.askedAt !== askedAt;
        return askedAt !== null && !legacyQuestion(notice);
      });
    });
    if (updated.some((n, i) => n !== this.items[i])) this.save(updated);
  }

  private save(items: Notice[]) {
    this.items = items;
    try {
      const temp = this.file + '.tmp';
      writeFileSync(temp, JSON.stringify(items), { mode: 0o600 });
      renameSync(temp, this.file);
    } catch (error) {
      console.error('Cannot save notifications', error);
    }
    this.changed(items);
  }
}
