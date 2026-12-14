import type { CreateThreadParams, Thread } from '@sessionhub/protocol';
import { RpcError } from '@sessionhub/protocol';
import type { GithubService } from '../github/github-service.ts';
import { replyCopy } from '../changes/thread-copies.ts';
import { changesChanged, type Notifier } from '../notifier.ts';
import type { Store } from '../store/store.ts';
import type { SessionService } from './session-service.ts';
import { formatComment } from './terminal-input.ts';

const NO_TRACKING_SESSION =
  'no running session tracks this pull request; reopen one to answer here';

export interface ThreadServiceOptions {
  store: Store;
  sessions: SessionService;
  github: GithubService;
  notifier: Notifier;
}

/** Comment threads on code: the owner's own and those mirrored from GitHub. */
export class ThreadService {
  private readonly store: Store;
  private readonly sessions: SessionService;
  private readonly github: GithubService;
  private readonly notifier: Notifier;

  constructor(options: ThreadServiceOptions) {
    this.store = options.store;
    this.sessions = options.sessions;
    this.github = options.github;
    this.notifier = options.notifier;
  }

  create(params: CreateThreadParams): Thread {
    if (!params.body.trim()) throw new RpcError('the comment is empty', 'invalid');
    this.sessions.get(params.sessionId);
    return this.store.transaction(() => {
      const threadId = this.store.createThread({
        sessionId: params.sessionId,
        root: params.root,
        path: params.path,
        fromLine: params.fromLine,
        toLine: params.toLine,
      });
      return this.addAndSend(threadId, params.body);
    });
  }

  /**
   * Adds the owner's message and types it into the session. On a GitHub thread the
   * first message also carries the reviewer's comment, so the agent sees it. A GitHub
   * thread has a copy in each session that tracks the pull request, so the reply goes to
   * the copy that `replyCopy` picks now among the sessions in the viewer's Changes view.
   */
  reply(threadId: number, body: string, viewerId: string): Thread {
    return this.store.transaction(() =>
      this.addAndSend(this.replyTarget(threadId, viewerId), body),
    );
  }

  private replyTarget(threadId: number, viewerId: string): number {
    const thread = this.get(threadId);
    if (!thread.github) return threadId;
    const shown = new Set([
      viewerId,
      ...this.store.descendantsOf(viewerId).map((session) => session.id),
    ]);
    const copies = this.store
      .githubThreadCopies(thread.github.threadId)
      .filter((copy) => shown.has(copy.sessionId));
    const target = replyCopy(copies, viewerId, (id) => this.sessions.agentRunning(id));
    if (!target) throw new RpcError(NO_TRACKING_SESSION, 'invalid');
    return target.id;
  }

  /**
   * Call it inside a transaction: it types the message last and throws when the
   * message cannot reach the agent, so the rollback leaves no message that the agent
   * did not get.
   */
  private addAndSend(threadId: number, body: string): Thread {
    const thread = this.get(threadId);
    const firstToAgent = !thread.messages.some((message) => message.author === 'you');
    const reviewer = thread.github
      ? thread.messages.find((message) => message.author === 'github')
      : undefined;
    if (!body.trim() && !(reviewer && firstToAgent))
      throw new RpcError('the message is empty', 'invalid');
    const session = this.sessions.get(thread.sessionId);
    if (session.outside) {
      throw new RpcError(
        'this session runs in a terminal outside sessionhub, so a comment cannot reach it',
        'invalid',
      );
    }
    const text = formatComment(
      thread,
      body,
      reviewer && firstToAgent ? { author: reviewer.authorName, text: reviewer.body } : undefined,
    );
    this.store.addMessage({
      threadId,
      author: 'you',
      authorName: 'You',
      body: body.trim() || 'Look at this review comment.',
    });
    if (thread.resolved) this.store.updateThread(threadId, { resolved: false });
    if (!this.sessions.sendToAgent(thread.sessionId, text)) {
      throw new RpcError(
        thread.github
          ? NO_TRACKING_SESSION
          : 'the session has no running terminal; reopen it first',
        'invalid',
      );
    }
    this.changed(thread.sessionId);
    return this.get(threadId);
  }

  /** The agent's answer through reply_to_comment. */
  agentReply(sessionId: string, threadId: number, text: string, resolve: boolean): Thread {
    const thread = this.get(threadId);
    if (thread.sessionId !== sessionId)
      throw new RpcError(`comment ${threadId} belongs to another session`, 'invalid');
    const session = this.sessions.get(sessionId);
    const name = session.agent === 'claude' ? 'Claude' : session.agent;
    this.store.addMessage({ threadId, author: 'agent', authorName: name, body: text });
    if (resolve && !thread.github) this.store.updateThread(threadId, { resolved: true });
    this.changed(sessionId);
    return this.get(threadId);
  }

  /** On a GitHub thread it resolves the thread on GitHub and marks every copy of it. */
  async resolve(threadId: number, resolved: boolean): Promise<Thread> {
    const thread = this.get(threadId);
    if (thread.github) await this.github.setResolved(threadId, resolved);
    const copies = thread.github ? this.store.githubThreadCopies(thread.github.threadId) : [thread];
    this.store.transaction(() => {
      for (const copy of copies) this.store.updateThread(copy.id, { resolved });
    });
    for (const copy of copies) this.changed(copy.sessionId);
    return this.get(threadId);
  }

  async postToGithub(messageId: number): Promise<Thread> {
    await this.github.postReply(messageId);
    const message = this.store.getMessage(messageId)!;
    return this.get(message.threadId);
  }

  private changed(sessionId: string): void {
    changesChanged(this.notifier, this.store, sessionId);
  }

  private get(threadId: number): Thread {
    const thread = this.store.getThread(threadId);
    if (!thread) throw new RpcError(`no comment ${threadId}`, 'not_found');
    return thread;
  }
}
