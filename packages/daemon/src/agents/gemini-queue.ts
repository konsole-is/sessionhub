import { statSync } from 'node:fs';
import { readRegularFile, type FileIdentity } from '../fs/regular-file.ts';
import { randomUUID } from 'node:crypto';
import { aborted, isDeepStrictEqual } from 'node:util';
import { RpcError, type Overview } from '@sessionhub/protocol';
import { sameNews, type PullRequestNews } from '../review/review-service.ts';
import type { SendOptions, SessionServiceOptions } from '../sessions/session-service.ts';
import type { PendingComment, SessionRecord, Store } from '../store/store.ts';
import { entryRevision } from '../review/waiting.ts';
import { noteDelivery } from '../projects/change-notes.ts';
import { ProjectUpdates } from '../projects/project-updates.ts';
import { geminiAcceptance, sendToGemini } from './gemini-inbox.ts';
import { labelled, type MessageLabel } from './message-label.ts';

interface Message {
  id: string;
  conversationId: string | null;
  texts: string[];
  label: MessageLabel;
  guarded: boolean;
  questionId?: string | undefined;
  local?: { id: number; body: string; head?: string | undefined; wasResolved: boolean };
  manualFix?: { id: number; body: string };
  expireOnRestart?: boolean | undefined;
  ciResult?: SendOptions['ciResult'];
  prNews?: SendOptions['prNews'];
  projectNote?: ReturnType<NonNullable<SendOptions['projectNote']>>;
  autoFix?: Array<{ id: number; pending: PendingComment; head: string | null | undefined }>;
  feedbackBatch?: string | undefined;
  comment?: {
    id: number;
    pending: PendingComment | null;
    reviewHead?: string | undefined;
    wasResolved?: boolean;
    discussion?: {
      key: string;
      ref: string;
      head?: string | null | undefined;
      revision?: string | undefined;
      openedAt?: number | undefined;
      provisional?: boolean;
      askedAt?: number | undefined;
    };
  };
  transcript?: FileIdentity | undefined;

  attempted: boolean;
  attemptedAt?: number;
  deferred?: boolean;
}

interface Binding {
  conversationId: string;
  transcriptPath: string | null;
  searchPath: string;
}

export function fitsGeminiMessage(input: string, label: MessageLabel, id = randomUUID()) {
  const text = labelled(input, label, null, id);
  if (text.includes('\0')) return false;
  // Leave room for the rest of the Windows command line and for Linux's per-argument limit.
  if (process.platform === 'win32')
    return text.length + (text.match(/[\\"]/g)?.length ?? 0) <= 30_000;
  return Buffer.byteLength(text) <= 100 * 1024;
}

function ownerRequest(request: PendingComment | null | undefined) {
  if (request && ('local' in request || ('key' in request && !request.auto))) return request;
}

function transcriptIdentity(path: string) {
  try {
    const stat = statSync(path, { bigint: true });
    if (stat.isFile())
      return { file: String(stat.dev) + '/' + String(stat.ino), size: Number(stat.size) };
  } catch {
    return;
  }
}

type Retry = { id: string; transcript: FileIdentity };
type Listener = { sessionId: string; options: SendOptions; resolve: (sent: boolean) => void };

interface DeliveryEvents {
  recovered(sessionId: string, deliveryId: string, at: number): void;
  questionAnswered(sessionId: string): void;
  reportingPermission?(sessionId: string): boolean;
}

export interface GeminiNews {
  current(entry: PullRequestNews): PullRequestNews | undefined;
  confirm(entry: PullRequestNews): void;
}

/** Pending messages belong to the original conversation, including across a daemon restart. */
export class GeminiQueue {
  private readonly store: Store;
  private readonly binding: (sessionId: string) => Binding | undefined;
  private readonly changed: (sessionId: string, threadsChanged?: boolean) => void;
  private readonly env: NodeJS.ProcessEnv;
  private readonly confirmComment: ((id: number, pending: PendingComment) => void) | undefined;
  private readonly canRetryFeedback:
    ((sessionId: string, requests: PendingComment[]) => boolean | 'wait') | undefined;
  private readonly hasReadItem: ((key: string) => boolean) | undefined;
  private readonly news: GeminiNews | undefined;
  private readonly projectWakes: SessionServiceOptions['projectWakes'];
  private readonly deliveryEvents: DeliveryEvents | undefined;
  private readonly commentAccepted: ((sessionId: string) => void) | undefined;
  private readonly submit: typeof sendToGemini;
  private readonly listeners = new Map<string, Listener>();
  private readonly reschedule = new Set<string>();
  private readonly running = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  private readonly abort = new AbortController();

  constructor(
    store: Store,
    binding: (sessionId: string) => Binding | undefined,
    changed: (sessionId: string, threadsChanged?: boolean) => void,
    env: NodeJS.ProcessEnv,
    submit = sendToGemini,
    confirmComment?: (id: number, pending: PendingComment) => void,
    canRetryFeedback?: (sessionId: string, requests: PendingComment[]) => boolean | 'wait',
    hasReadItem?: (key: string) => boolean,
    deliveryEvents?: DeliveryEvents,
    commentAccepted?: (sessionId: string) => void,
    news?: GeminiNews,
    projectWakes?: SessionServiceOptions['projectWakes'],
  ) {
    this.store = store;
    this.binding = binding;
    this.changed = changed;
    this.env = env;
    this.submit = submit;
    this.confirmComment = confirmComment;
    this.canRetryFeedback = canRetryFeedback;
    this.hasReadItem = hasReadItem;
    this.news = news;
    this.projectWakes = projectWakes;
    this.deliveryEvents = deliveryEvents;
    this.commentAccepted = commentAccepted;
  }

  newQuestion(sessionId: string) {
    this.store.setValue('gemini-question:' + sessionId, randomUUID());
  }

  questionId(sessionId: string) {
    // A question saved by an older daemon has no ID.
    return this.store.value('gemini-question:' + sessionId) ?? sessionId;
  }

  private matchingQuestion(sessionId: string, message: Message) {
    const session = this.store.getSession(sessionId);
    if (
      session?.agentSessionId !== message.conversationId ||
      this.questionId(sessionId) !== message.questionId
    )
      return;
    return {
      session,
      visible: session.state === 'needs_you' && session.attentionKind === 'question',
    };
  }

  private confirmAnswer(sessionId: string, message: Message) {
    const match = this.matchingQuestion(sessionId, message);
    if (!match) return;
    if (match.visible)
      this.store.updateSession(sessionId, {
        state: match.session.needsReopen ? 'idle' : 'working',
        attention: null,
      });
    this.deliveryEvents?.questionAnswered(sessionId);
  }

  hasQueuedLocal(sessionId: string, threadId: number) {
    return this.read(sessionId).some((message) => message.local?.id === threadId);
  }

  pendingCommentDeliveries(sessionId: string) {
    return new Set(
      this.read(sessionId)
        .filter((m) => m.attempted && m.comment && m.comment.id > 0)
        .map((m) => m.id),
    );
  }

  private recordReceipt(id: number, pending: PendingComment | null, at: number | undefined) {
    const request = ownerRequest(pending);
    if (!request || at === undefined || !Number.isFinite(at)) return;
    if ('key' in request) request.receivedAt = at;
    else request.at = at;
    this.store.setPendingComment(id, request);
  }

  private recovered(sessionId: string, message: Message, receiptAt: number) {
    if (message.questionId && !this.matchingQuestion(sessionId, message)) return;
    const at = Number.isFinite(receiptAt) ? receiptAt : message.attemptedAt;
    if (at !== undefined) this.deliveryEvents?.recovered(sessionId, message.id, at);
  }

  /** A reply can confirm a queued request only after Gemini records that delivery. */
  confirmFromReply(
    sessionId: string,
    commentId: number,
    pending: PendingComment | null,
    confirm: () => void,
  ) {
    const matches = (entry: { id: number; pending: PendingComment | null }) =>
      entry.id === commentId && JSON.stringify(entry.pending) === JSON.stringify(pending);
    const message = this.read(sessionId).find(
      (m) => (m.comment && matches(m.comment)) || m.autoFix?.some(matches),
    );
    let deliveredAt: number | undefined;
    if (message) {
      const status = this.binding(sessionId);
      if (
        !message.attempted ||
        !status?.transcriptPath ||
        status.conversationId !== message.conversationId
      )
        return false;
      const receipt = geminiAcceptance(status.transcriptPath, message.id);
      if (!receipt) return false;
      deliveredAt = receipt.at;
      this.recovered(sessionId, message, receipt.at);
    }
    this.store.transaction(() => {
      this.recordReceipt(commentId, pending, deliveredAt);
      confirm();
    });
    return true;
  }

  pendingCi(sessionId: string) {
    return this.read(sessionId).find((m) => m.ciResult && m.attempted)?.ciResult;
  }

  restoreNews(purpose: string, identify: (sessionId: string, text: string) => PullRequestNews[]) {
    for (const { id } of this.store.listSessions()) {
      const queue = this.read(id);
      let changed = false;
      const current = queue.filter((message) => {
        if (
          !message.expireOnRestart ||
          message.prNews ||
          message.label.from !== 'sessionhub' ||
          message.label.purpose !== purpose
        )
          return true;
        changed = true;
        if (!message.attempted) return false;
        message.prNews = identify(id, message.texts[0]!);
        delete message.expireOnRestart;
        return message.prNews.length > 0;
      });
      if (changed) this.write(id, current);
    }
  }

  newsGroup(entry: PullRequestNews) {
    const conversation = this.store.getSession(entry.sessionId)?.agentSessionId;
    return this.read(entry.sessionId).find(
      (message) =>
        message.attempted &&
        message.conversationId === conversation &&
        message.prNews?.some((old) => sameNews(old, entry)),
    )?.id;
  }

  private expired(message: Message) {
    const listener = this.listeners.get(message.id);
    if (listener) return !!listener.options.signal?.aborted;
    return (
      (message.expireOnRestart || message.label.from !== 'sessionhub') &&
      this.missingChecks(message)
    );
  }

  private needsProducer(message: Message) {
    return (
      !message.expireOnRestart && message.label.from === 'sessionhub' && this.missingChecks(message)
    );
  }

  private missingChecks(message: Message) {
    return (
      message.guarded &&
      !message.local &&
      !message.comment &&
      !message.autoFix &&
      !message.projectNote &&
      !this.listeners.has(message.id)
    );
  }

  private awaitingRefresh(message: Message) {
    const discussion = message.comment?.discussion;
    return (
      !!discussion &&
      (message.attempted || !this.listeners.has(message.id)) &&
      this.hasReadItem?.(discussion.key) === false
    );
  }

  private read(sessionId: string): Message[] {
    const queue: Message[] = JSON.parse(this.store.value('gemini-messages:' + sessionId) ?? '[]');
    for (const message of queue)
      if (message.prNews && !Array.isArray(message.prNews)) message.prNews = [message.prNews];
    const waiting = (m: Message) =>
      this.needsProducer(m) || this.awaitingRefresh(m)
        ? 2
        : m.deferred || (m.attempted && this.expired(m))
          ? 1
          : 0;
    return queue.sort((a, b) => waiting(a) - waiting(b));
  }

  private write(sessionId: string, queue: Message[], threadsChanged = false) {
    this.store.setValue(
      'gemini-messages:' + sessionId,
      queue.length ? JSON.stringify(queue) : null,
    );
    this.changed(sessionId, threadsChanged);
  }

  private recoverManualFixes(sessionId: string, queue = this.read(sessionId)) {
    const unsent: NonNullable<Message['manualFix']>[] = [];
    const current = queue.filter(({ id, attempted, manualFix }) => {
      if (!manualFix || attempted || this.listeners.has(id)) return true;
      unsent.push(manualFix);
      return false;
    });
    if (unsent.length)
      this.store.transaction(() => {
        for (const { id, body } of unsent)
          if (this.store.getThread(id)?.sessionId === sessionId)
            this.store.keepUnsentComment(id, body);
        this.write(sessionId, current, true);
      });
    return current;
  }

  /** After the first attempt, the queue holds the answer until Gemini confirms delivery. */
  hasDecisionAnswer(session: SessionRecord): boolean {
    const { id, projectId, agentSessionId } = session;
    if (!projectId) return false;
    return (
      new ProjectUpdates(this.store).isAnswer(id, projectId) ||
      this.read(id).some(
        (message) =>
          message.conversationId === agentSessionId &&
          message.projectNote?.projectId === projectId &&
          message.projectNote.decisionAnswer,
      )
    );
  }

  pending(sessionId: string): Overview['pendingDelivery'] {
    const queue = this.read(sessionId);
    const message = queue[0];
    if (!message) return;
    const { id, label, attempted } = message;
    const state =
      this.needsProducer(message) || this.awaitingRefresh(message)
        ? 'checking'
        : this.running.has(sessionId)
          ? 'sending'
          : attempted
            ? 'uncertain'
            : 'waiting';
    return { id, purpose: label.purpose, count: queue.length, state };
  }

  /** Null means the queue refused the message. A queued delivery settles later. */
  enqueue(
    sessionId: string,
    input: string | string[],
    options: SendOptions,
  ): Promise<boolean> | null {
    const texts = typeof input === 'string' ? [input] : input;
    const { signal } = options;
    if (!texts.length || this.abort.signal.aborted || signal?.aborted) return null;
    const id = randomUUID();
    if (!texts.every((text) => fitsGeminiMessage(text, options.label, id))) return null;
    const session = this.store.getSession(sessionId)!;
    const guarded = !!(options.ready || options.canSubmit || signal || options.beforeSubmit);
    let queue = this.recoverManualFixes(sessionId);
    const { label, questionId, prNews } = options;
    if (questionId && queue.some((m) => m.questionId === questionId)) return null;
    const includes = (old: PullRequestNews) => prNews?.some((now) => sameNews(old, now));
    // A restarted producer must supply fresh checks. Its new notification supersedes stale work.
    const orphan = (m: Message) =>
      guarded &&
      !(m.attempted && options.beforeSubmit && !m.ciResult && !m.prNews) &&
      this.needsProducer(m) &&
      (!m.ciResult || m.ciResult.key === options.ciResult?.key) &&
      (!m.prNews || m.prNews.some(includes)) &&
      m.label.purpose === label.purpose &&
      m.label.from === label.from;
    const sameUpdate = (m: Message) => {
      if (prNews) return !!m.prNews;
      if (options.ciResult) return isDeepStrictEqual(m.ciResult, options.ciResult);
      return isDeepStrictEqual(m.texts, texts);
    };
    let message = queue.find(
      (m) =>
        label.from === 'sessionhub' &&
        orphan(m) &&
        m.conversationId === session.agentSessionId &&
        sameUpdate(m),
    );
    if (message?.prNews && prNews) {
      // One PR can be waiting for its first refresh while another in the same prompt is ready.
      if (message.prNews.some((old) => !includes(old) && this.news?.current(old))) {
        this.wake(sessionId);
        return null;
      }
      message.prNews = prNews;
    }
    if (message && (options.ciResult || prNews)) message.texts = texts;
    if (!message) {
      queue = queue.filter((m) => !orphan(m));
      message = {
        id,
        texts,
        label,
        guarded,
        questionId,
        expireOnRestart: options.expireOnRestart,
        ciResult: options.ciResult,
        feedbackBatch: options.feedbackBatch,
        prNews,
        conversationId: session.agentSessionId,
        attempted: false,
      };
      if (options.commentId && options.localComment) {
        message.local = {
          id: options.commentId,
          body: options.localComment,
          head: this.store.review(sessionId)?.head,
          wasResolved: this.store.getThread(options.commentId)?.resolved === true,
        };
      }
      if (options.commentId && options.commentId > 0 && options.manualFixBody)
        message.manualFix = { id: options.commentId, body: options.manualFixBody };
      if (options.commentId && options.commentId < 0) {
        const discussion = options.discussion;
        const existing = discussion && this.store.hasDiscussion(discussion.key, discussion.ref);
        options.beforeSubmit?.();
        message.comment = this.comment(options.commentId, discussion);
        if (!existing && message.comment.discussion) message.comment.discussion.provisional = true;
      }
      queue.push(message);
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const listener: Listener = {
      sessionId,
      options,
      resolve: (sent) => {
        signal?.removeEventListener('abort', cancel);
        resolve(sent);
      },
    };
    const cancel = () => {
      const current = this.read(sessionId);
      const pending = current.find((m) => this.listeners.get(m.id) === listener);
      if (!pending || pending.attempted) return;
      this.listeners.delete(pending.id);
      this.write(
        sessionId,
        current.filter((m) => m !== pending),
      );
      listener.resolve(false);
      this.wake(sessionId);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    this.listeners.set(message.id, listener);
    this.write(sessionId, queue);
    this.wake(sessionId);
    return promise;
  }

  retry(sessionId: string, id: string) {
    const first = this.read(sessionId)[0];
    if (
      !first ||
      first.id !== id ||
      !first.attempted ||
      this.running.has(sessionId) ||
      this.needsProducer(first)
    )
      throw new RpcError('That message is no longer available for retry.', 'invalid');
    const status = this.binding(sessionId);
    if (!status?.transcriptPath || first.conversationId !== status.conversationId)
      throw new RpcError('Reconnect to the original Gemini conversation first.', 'unavailable');
    const transcript = transcriptIdentity(status.transcriptPath);
    if (
      !transcript ||
      (first.transcript &&
        (first.transcript.file !== transcript.file || first.transcript.size > transcript.size)) ||
      !readRegularFile(status.transcriptPath, 1, { followSymlinks: true })
    )
      throw new RpcError(
        'Cannot verify the Gemini transcript. Reconnect and try again.',
        'unavailable',
      );
    const discussion = first.comment?.discussion;
    if (discussion && this.hasReadItem?.(discussion.key) === false)
      throw new RpcError(
        'Wait for a refresh of the pull request or issue before retrying.',
        'unavailable',
      );
    const expired = this.expired(first);
    this.wake(sessionId, { id, transcript });
    if (expired)
      throw new RpcError(
        'This request expired. Check the original conversation before sending again.',
        'invalid',
      );
  }

  /** Recheck a paused queue when the visible conversation changes. Only the owner can request a retry. */
  wake(sessionId: string, retry?: Retry) {
    if (this.abort.signal.aborted || !this.read(sessionId).length) return;
    if (this.running.has(sessionId)) {
      this.reschedule.add(sessionId);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.abort.signal]);
    const done = Promise.resolve()
      .then(() => this.drain(sessionId, signal, retry))
      .catch(() => {
        this.store.addActivity(sessionId, 'Could not verify Gemini message delivery.', 'attention');
      })
      .finally(() => {
        this.running.delete(sessionId);
        if (this.reschedule.delete(sessionId) && !signal.aborted) this.wake(sessionId);
        this.changed(sessionId);
      });
    this.running.set(sessionId, { controller, done });
    if (retry) this.changed(sessionId);
  }

  private head(key: string) {
    const detail = this.store.hostItems().get(key)?.detail;
    return detail && 'headRefOid' in detail ? detail.headRefOid : undefined;
  }

  private autoFixEntry(id: number, pending: PendingComment) {
    if ('local' in pending) throw new Error('Missing auto-fix reservation.');
    const key = 'key' in pending ? pending.key : pending.privateAnswer.key;
    return { id, pending, head: this.head(key) };
  }

  private currentFeedback(feedback: NonNullable<Message['autoFix']>) {
    // An owner answer and a newer review comment can share the thread's one pending reply.
    const latest = new Map(feedback.map((entry) => [entry.id, entry]));
    for (const [id, entry] of latest) {
      const current = this.store.pendingComment(id);
      if (
        !current ||
        'local' in current ||
        JSON.stringify(this.autoFixEntry(id, current)) !== JSON.stringify(entry)
      )
        return false;
    }
    return true;
  }

  private discussion({ key, ref }: NonNullable<SendOptions['discussion']>) {
    const detail = this.store.hostItems().get(key)?.detail;
    return {
      key,
      ref,
      head: detail && 'headRefOid' in detail ? detail.headRefOid : undefined,
      revision: entryRevision(detail, ref),
      openedAt: this.store.hostDiscussions().get(key)?.get(ref),
      askedAt: this.store.openHostQuestion(key, ref)?.askedAt,
    };
  }

  private comment(id: number, discussion: SendOptions['discussion']) {
    return {
      id,
      ...(discussion && { discussion: this.discussion(discussion) }),
      pending: this.store.pendingComment(id),
      wasResolved: id > 0 && this.store.getThread(id)?.resolved === true,
    };
  }

  private canRetryComment(sessionId: string, comment: NonNullable<Message['comment']>) {
    const { id, discussion, pending: request } = comment;
    if (request && 'local' in request && this.store.review(sessionId)?.head !== comment.reviewHead)
      return false;
    if (discussion) {
      const current = this.discussion(discussion);
      if (request && 'key' in request && request.ref === 'conflict' && request.askedAt === null) {
        const detail = this.store.hostItems().get(request.key)?.detail;
        if (!detail || !('mergeable' in detail) || detail.mergeable !== 'conflicting') return false;
      }
      if (
        current.openedAt === undefined ||
        current.head !== discussion.head ||
        current.revision !== discussion.revision ||
        current.openedAt !== discussion.openedAt ||
        current.askedAt !== discussion.askedAt
      )
        return false;
    }
    if (id < 0) return !!this.store.getMessage(-id)?.privateReplyPending;
    const thread = this.store.getThread(id);
    return !!thread && (!thread.resolved || comment.wasResolved === true);
  }

  private rejectComment(id: number, request: PendingComment, reject?: () => void) {
    if ('privateAnswer' in request) return;
    if (reject) reject();
    else {
      const earlier = 'local' in request ? [...(request.earlier ?? [])] : [];
      const previous = earlier.pop();
      this.store.setPendingComment(
        id,
        previous
          ? {
              local: previous.body,
              at: previous.at,
              ...(earlier.length && { earlier }),
            }
          : null,
      );
    }
    this.store.keepUnsentComment(id, 'local' in request ? request.local : request.body);
  }

  private async drain(sessionId: string, runSignal: AbortSignal, retry?: Retry) {
    while (!runSignal.aborted) {
      const queue = this.recoverManualFixes(sessionId);
      let changed = false;
      const current = queue.filter((entry) => {
        if (!entry.attempted && this.missingChecks(entry)) return false;
        const { id, ciResult, prNews } = entry;
        const news = this.news;
        if (prNews && news) {
          const valid = prNews.filter((entry) => news.current(entry));
          if (valid.length !== prNews.length) {
            this.listeners.get(id)?.resolve(false);
            this.listeners.delete(id);
            if (!valid.length) return false;
            entry.prNews = valid;
            changed = true;
          }
        }
        if (!ciResult || this.listeners.has(id)) return true;
        const result = this.store.ciResult(ciResult.key);
        return result?.status === 'due' && result.foundAt === ciResult.foundAt;
      });
      if (changed || current.length !== queue.length) {
        this.write(sessionId, current);
        continue;
      }
      const message = queue[0];
      if (!message) return;
      const { id, label, texts, attempted } = message;
      const status = this.binding(sessionId);
      const session = this.store.getSession(sessionId);
      if (
        !status?.transcriptPath ||
        session?.agentSessionId !== status.conversationId ||
        (message.conversationId && message.conversationId !== status.conversationId)
      )
        return;
      const { transcriptPath } = status;
      const listener = this.listeners.get(id);
      const options = listener?.options;
      const comment = message.comment;
      const local = message.local;
      const feedback = message.autoFix;
      if (this.needsProducer(message) && !(message.prNews && this.news)) return;
      const pending = () =>
        message.comment &&
        JSON.stringify(this.store.pendingComment(message.comment.id)) ===
          JSON.stringify(message.comment.pending);
      const expected = retry?.id === id ? retry.transcript : undefined;
      let receipt = attempted
        ? geminiAcceptance(transcriptPath, id, !!expected, expected)
        : undefined;
      if (receipt) this.recovered(sessionId, message, receipt.at);
      let sent = !!receipt;
      if (!sent) {
        if (attempted && !expected) return;
        if (attempted && !message.transcript) {
          this.store.addActivity(
            sessionId,
            'Sessionhub could not identify the original Gemini transcript, so it did not resend the message. Check the conversation.',
            'attention',
          );
          return;
        }
        if (this.awaitingRefresh(message)) return;
        if (
          (message.projectNote || options?.projectNote) &&
          this.deliveryEvents?.reportingPermission?.(sessionId)
        )
          return;
        const prompt = options?.pendingPrompt?.();
        if (prompt) {
          await Promise.race([prompt, aborted(runSignal, prompt)]);
          continue;
        }
        const signal = options?.signal ? AbortSignal.any([options.signal, runSignal]) : runSignal;
        let ready: boolean;
        try {
          const note = message.projectNote;
          const eligible =
            feedback &&
            this.canRetryFeedback?.(
              sessionId,
              feedback.map((entry) => entry.pending),
            );
          const batch = message.feedbackBatch ?? id;
          if (
            eligible === 'wait' ||
            (feedback && this.projectWakes?.().canWake(session, batch) === false) ||
            (note &&
              noteDelivery(
                session,
                this.store,
                true,
                note.decisionAnswer &&
                  session.state === 'idle' &&
                  this.projectWakes?.().canWake(session, true) !== false,
              ) === 'keep')
          ) {
            message.deferred = true;
            this.write(sessionId, queue);
            retry = undefined;
            continue;
          }
          if (message.deferred) {
            delete message.deferred;
            this.write(sessionId, queue);
          }
          ready = this.store.transaction(() => {
            if (
              this.expired(message) ||
              signal.aborted ||
              (message.questionId && !this.matchingQuestion(sessionId, message)?.visible) ||
              options?.ready?.() === false ||
              options?.canSubmit?.() === false
            )
              return false;
            if (comment && (!pending() || !this.canRetryComment(sessionId, comment))) return false;
            if (local) {
              const thread = this.store.getThread(local.id);
              if (
                !thread ||
                thread.sessionId !== sessionId ||
                thread.host ||
                (thread.resolved && !local.wasResolved) ||
                this.store.review(sessionId)?.head !== local.head
              )
                return false;
            }
            if (
              note &&
              (this.store.projectOfSession(sessionId) !== note.projectId ||
                (note.changeId &&
                  !new ProjectUpdates(this.store).unread(sessionId).includes(note.changeId)))
            )
              return false;
            if (feedback && (!eligible || !this.currentFeedback(feedback))) return false;
            message.attemptedAt = Date.now();
            if (attempted) {
              const latest = transcriptIdentity(transcriptPath);
              if (!expected || latest?.file !== expected.file || latest.size !== expected.size)
                throw new Error('The transcript changed during retry.');
              message.transcript = latest;
              if (message.ciResult || message.prNews) options?.beforeSubmit?.();
              if (feedback) this.projectWakes?.().reserveWake(sessionId, batch);
              if (note) this.projectWakes?.().reserveWake(sessionId);
              const request = comment?.pending;
              if (comment && request && 'key' in request && !request.auto) {
                request.at = Date.now();
                this.store.setPendingComment(comment.id, request);
              }
              this.write(sessionId, queue);
              return true;
            }
            message.attempted = true;
            message.conversationId = status.conversationId;
            message.transcript = transcriptIdentity(transcriptPath);
            if (!comment) options?.beforeSubmit?.();
            if (local) {
              if (!listener)
                this.store.setPendingComment(
                  local.id,
                  this.store.localComment(local.id, local.body),
                );
              message.comment = { ...this.comment(local.id, undefined), reviewHead: local.head };
              delete message.local;
            }
            message.projectNote = options?.projectNote?.();
            if (options?.autoFixRequests)
              message.autoFix = options
                .autoFixRequests()
                .map(({ id, pending }) => this.autoFixEntry(id, pending));
            if (!message.comment && options?.commentId)
              message.comment = this.comment(options.commentId, options.discussion);
            delete message.manualFix;
            this.write(sessionId, queue);
            return true;
          });
        } catch (error) {
          if (attempted) throw error;
          ready = false;
        }
        if (!ready && attempted && message.prNews) {
          // A temporary refusal of Retry cannot rule out a receipt for the first attempt.
          this.listeners.delete(id);
          listener?.resolve(false);
          retry = undefined;
          continue;
        }
        if (ready) {
          sent = await this.submit({
            id,
            program: 'agy',
            cwd: session.cwd,
            env: { ...this.env, PATH: status.searchPath },
            conversationId: status.conversationId,
            transcriptPath,
            text: labelled(texts[0]!, label, null, id),
            onAccepted: (at) => {
              receipt = { at };
            },
            signal,
          });
          if (!sent) return;
        }
      }
      const request = ownerRequest(message.comment?.pending);
      const deliveredAt =
        sent && request ? (receipt ?? geminiAcceptance(transcriptPath, id))?.at : undefined;
      delete message.autoFix;
      const next =
        sent && texts.length > 1 && (!message.guarded || listener)
          ? { ...message, id: randomUUID(), texts: texts.slice(1), attempted: false }
          : undefined;
      this.store.transaction(() => {
        if (!listener && feedback) {
          for (const { id, pending } of feedback) {
            if ('local' in pending) continue;
            const key = 'privateAnswer' in pending ? pending.privateAnswer.key : pending.key;
            const auto = 'privateAnswer' in pending ? pending.privateAnswer : pending.auto;
            if (auto) this.store.finishHostSend(key, auto.id, auto.attempt, sent);
            if (JSON.stringify(this.store.pendingComment(id)) !== JSON.stringify(pending)) continue;
            if (sent) this.confirmComment?.(id, pending);
            else this.store.setPendingComment(id, null);
          }
        } else if (sent) {
          if (message.questionId) this.confirmAnswer(sessionId, message);
          if (message.comment && request && pending())
            this.recordReceipt(message.comment.id, request, deliveredAt);
          if (!listener && message.comment?.pending && pending())
            this.confirmComment?.(message.comment.id, message.comment.pending);
          else if (!listener && comment?.discussion && comment.id < 0) {
            const { key, ref } = comment.discussion;
            if (this.canRetryComment(sessionId, comment))
              this.store.setDiscussionWait(key, ref, sessionId);
          } else if (!listener && message.prNews) {
            for (const entry of message.prNews) this.news?.confirm(entry);
          } else options?.onSubmitted?.();
        } else if (local && !listener && this.store.getThread(local.id)?.sessionId === sessionId) {
          this.store.keepUnsentComment(local.id, local.body);
        } else if (attempted && feedback) {
          options?.onInboxRejected?.();
        } else if (comment && comment.id > 0 && comment.pending && pending()) {
          this.rejectComment(comment.id, comment.pending, options?.onInboxRejected);
        } else if (comment && comment.id < 0) {
          const owner = this.store.getMessage(-comment.id);
          if (attempted) {
            if (owner) this.store.endPrivateReplyWait(owner.threadId, owner.id);
          } else if (listener) listener.options.onInboxRejected?.();
          else if (owner) this.store.discardUnsentComment(owner.threadId, owner.id, false);
        }
        const rest = this.read(sessionId).filter((m) => m.id !== id);
        if (!sent && !attempted && comment?.discussion?.provisional) {
          const { key, ref, openedAt } = comment.discussion;
          const other = rest.find((m) => {
            const d = m.comment?.discussion;
            return d && d.key === key && d.ref === ref && d.openedAt === openedAt;
          });
          if (other?.comment?.discussion) other.comment.discussion.provisional = true;
          else if (
            this.store.hostDiscussions().get(key)?.get(ref) === openedAt &&
            !this.store.openHostQuestion(key, ref)
          )
            this.store.closeDiscussion(key, ref);
        }
        this.write(
          sessionId,
          next ? [next, ...rest] : rest,
          !listener && !!(local || comment || feedback),
        );
      });
      this.listeners.delete(id);
      if (listener && next) this.listeners.set(next.id, listener);
      else listener?.resolve(sent);
      if (sent && message.comment) this.commentAccepted?.(sessionId);
    }
  }

  stopSession(sessionId: string) {
    const run = this.running.get(sessionId);
    run?.controller.abort();
    return run?.done;
  }

  /** Once the sender stops, release waiting callers without confirming delivery. */
  finishSession(sessionId: string) {
    const queue = this.read(sessionId);
    for (const { id, attempted } of queue) {
      const listener = this.listeners.get(id);
      if (attempted) listener?.options.onUnconfirmed?.();
      listener?.resolve(false);
      this.listeners.delete(id);
    }
    this.recoverManualFixes(sessionId, queue);
  }

  async settle() {
    while (this.running.size)
      await Promise.all(Array.from(this.running.values(), (run) => run.done));
  }

  async stop() {
    this.abort.abort();
    await this.settle();
    const sessions = new Set(Array.from(this.listeners.values(), (listener) => listener.sessionId));
    for (const sessionId of sessions) this.finishSession(sessionId);
  }
}
