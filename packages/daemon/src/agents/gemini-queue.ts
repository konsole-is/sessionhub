import { readRegularFile } from '../fs/regular-file.ts';
import { randomUUID } from 'node:crypto';
import { RpcError, type Overview } from '@sessionhub/protocol';
import type { SendOptions } from '../sessions/session-service.ts';
import type { Store } from '../store/store.ts';
import { acceptedByGemini, sendToGemini } from './gemini-inbox.ts';
import { labelled, type MessageLabel } from './message-label.ts';

interface Message {
  id: string;
  conversationId: string | null;
  texts: string[];
  label: MessageLabel;
  guarded: boolean;
  attempted: boolean;
}

interface Binding {
  conversationId: string;
  transcriptPath: string | null;
  searchPath: string;
}

type Listener = { options: SendOptions; resolve: (sent: boolean) => void };

/** Pending messages belong to the original conversation, including across a daemon restart. */
export class GeminiQueue {
  private readonly store: Store;
  private readonly binding: (sessionId: string) => Binding | undefined;
  private readonly changed: (sessionId: string) => void;
  private readonly env: NodeJS.ProcessEnv;
  private readonly submit: typeof sendToGemini;
  private readonly listeners = new Map<string, Listener>();
  private readonly reschedule = new Set<string>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly abort = new AbortController();

  constructor(
    store: Store,
    binding: (sessionId: string) => Binding | undefined,
    changed: (sessionId: string) => void,
    env: NodeJS.ProcessEnv,
    submit = sendToGemini,
  ) {
    this.store = store;
    this.binding = binding;
    this.changed = changed;
    this.env = env;
    this.submit = submit;
  }

  private read(sessionId: string): Message[] {
    const queue: Message[] = JSON.parse(this.store.value('gemini-messages:' + sessionId) ?? '[]');
    const waiting = (m: Message) => Number(m.guarded && !this.listeners.has(m.id));
    return queue.sort((a, b) => waiting(a) - waiting(b));
  }

  private write(sessionId: string, queue: Message[]) {
    this.store.setValue(
      'gemini-messages:' + sessionId,
      queue.length ? JSON.stringify(queue) : null,
    );
    this.changed(sessionId);
  }

  pending(sessionId: string): Overview['pendingDelivery'] {
    const queue = this.read(sessionId);
    const message = queue[0];
    if (!message) return;
    const { id, label, attempted, guarded } = message;
    const state =
      guarded && !this.listeners.has(id)
        ? 'checking'
        : this.running.has(sessionId)
          ? 'sending'
          : attempted
            ? 'uncertain'
            : 'waiting';
    return { id, purpose: label.purpose, count: queue.length, state };
  }

  enqueue(sessionId: string, input: string | string[], options: SendOptions): Promise<boolean> {
    const texts = typeof input === 'string' ? [input] : input;
    const { signal } = options;
    if (!texts.length || this.abort.signal.aborted || signal?.aborted)
      return Promise.resolve(false);
    const session = this.store.getSession(sessionId)!;
    const guarded = !!(options.ready || options.canSubmit || signal || options.beforeSubmit);
    let queue = this.read(sessionId);
    const { label } = options;
    // A restarted producer must supply fresh checks. Its new notification supersedes stale work.
    const orphan = (m: Message) =>
      guarded &&
      !(m.attempted && options.beforeSubmit) &&
      m.guarded &&
      !this.listeners.has(m.id) &&
      m.label.purpose === label.purpose &&
      m.label.from === label.from;
    let message = queue.find(
      (m) =>
        orphan(m) &&
        m.conversationId === session.agentSessionId &&
        m.texts.length === texts.length &&
        m.texts.every((t, i) => t === texts[i]),
    );
    if (!message) {
      queue = queue.filter((m) => !orphan(m));
      message = {
        id: randomUUID(),
        texts,
        label,
        guarded,
        conversationId: session.agentSessionId,
        attempted: false,
      };
      queue.push(message);
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const listener: Listener = {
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
      (first.guarded && !this.listeners.has(id))
    )
      throw new RpcError('That message is no longer available for retry.', 'invalid');
    const status = this.binding(sessionId);
    if (!status?.transcriptPath || first.conversationId !== status.conversationId)
      throw new RpcError('Reconnect to the original Gemini conversation first.', 'unavailable');
    if (!readRegularFile(status.transcriptPath, 1, { followSymlinks: true }))
      throw new RpcError(
        'Cannot verify the Gemini transcript. Reconnect and try again.',
        'unavailable',
      );
    this.wake(sessionId, id);
  }

  /** Recheck a paused queue when the visible conversation changes. Only the owner can request a retry. */
  wake(sessionId: string, retryId?: string) {
    if (this.abort.signal.aborted || !this.read(sessionId).length) return;
    if (this.running.has(sessionId)) {
      this.reschedule.add(sessionId);
      return;
    }
    const run = Promise.resolve()
      .then(() => this.drain(sessionId, retryId))
      .catch(() => {
        this.store.addActivity(sessionId, 'Could not verify Gemini message delivery.', 'attention');
      })
      .finally(() => {
        this.running.delete(sessionId);
        if (this.reschedule.delete(sessionId)) this.wake(sessionId);
        this.changed(sessionId);
      });
    this.running.set(sessionId, run);
  }

  private async drain(sessionId: string, retryId?: string) {
    while (!this.abort.signal.aborted) {
      const queue = this.read(sessionId);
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
      const listener = this.listeners.get(id);
      const options = listener?.options;
      if (message.guarded && !listener) return;
      let sent = attempted && acceptedByGemini(status.transcriptPath, id);
      if (!sent) {
        if (attempted && retryId !== id) return;
        const signal = options?.signal
          ? AbortSignal.any([options.signal, this.abort.signal])
          : this.abort.signal;
        let ready: boolean;
        try {
          ready =
            !signal.aborted && (options?.ready?.() ?? true) && (options?.canSubmit?.() ?? true);
          if (ready && !attempted) {
            message.attempted = true;
            message.conversationId = status.conversationId;
            this.store.transaction(() => {
              options?.beforeSubmit?.();
              this.write(sessionId, queue);
            });
          }
        } catch {
          ready = false;
        }
        if (ready) {
          sent = await this.submit({
            id,
            program: 'agy',
            cwd: session.cwd,
            env: { ...this.env, PATH: status.searchPath },
            conversationId: status.conversationId,
            transcriptPath: status.transcriptPath,
            text: labelled(texts[0]!, label, null, id),
            signal,
          });
          if (!sent) return;
        }
      }
      const next =
        sent && texts.length > 1
          ? { ...message, id: randomUUID(), texts: texts.slice(1), attempted: false }
          : undefined;
      this.store.transaction(() => {
        if (sent) options?.onSubmitted?.();
        const rest = this.read(sessionId).filter((m) => m.id !== id);
        this.write(sessionId, next ? [next, ...rest] : rest);
      });
      this.listeners.delete(id);
      if (listener && next) this.listeners.set(next.id, listener);
      else listener?.resolve(sent);
    }
  }

  async settle() {
    while (this.running.size) await Promise.all(this.running.values());
  }

  async stop() {
    this.abort.abort();
    await this.settle();
    for (const listener of this.listeners.values()) listener.resolve(false);
    this.listeners.clear();
  }
}
