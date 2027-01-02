import type { Message, Thread } from '@sessionhub/protocol';
import type { FakeBridge, FakeHandlers } from '../../../demo/fake-bridge.ts';
import { isAbout } from '../../reviews/review.ts';

/** How long the agent takes for an answer. */
export const ANSWER_MS = 1_000;

export const AGENT = 'Claude';

export interface DemoThreads {
  list: () => Thread[];
  /** A new thread, which `list` does not hold. */
  thread: (patch: Partial<Thread>) => Thread;
  message: (
    threadId: number,
    author: 'you' | 'agent',
    body: string,
    patch?: Partial<Message>,
  ) => Message;
  handlers: Pick<FakeHandlers, 'threads.create' | 'threads.reply' | 'threads.resolve'>;
}

/** The threads of the user with the agent of one session. Each message gets the answer `answer`. */
export function demoThreads({
  sessionId,
  root,
  answer,
  emit,
  initial = [],
}: {
  sessionId: string;
  root: string;
  answer: string;
  emit: FakeBridge['emit'];
  initial?: Thread[];
}): DemoThreads {
  let threads = initial;
  let lastId = 100;
  const nextId = () => ++lastId;

  const thread: DemoThreads['thread'] = (patch) => ({
    id: nextId(),
    sessionId,
    root,
    path: '',
    fromLine: null,
    toLine: null,
    resolved: false,
    host: null,
    fix: false,
    createdAt: Date.now(),
    messages: [],
    ...patch,
  });
  const message: DemoThreads['message'] = (threadId, author, body, patch) => ({
    id: nextId(),
    threadId,
    author,
    authorName: author === 'you' ? 'You' : AGENT,
    body,
    at: Date.now(),
    postedToHost: false,
    fromTranscript: false,
    ...patch,
  });
  const change = (threadId: number, patch: (thread: Thread) => Partial<Thread>): Thread => {
    threads = threads.map((each) => (each.id === threadId ? { ...each, ...patch(each) } : each));
    emit('changed', { topic: 'changes', sessionId });
    return threads.find(({ id }) => id === threadId)!;
  };
  const say = (threadId: number, author: 'you' | 'agent', body: string) =>
    change(threadId, ({ messages }) => ({
      messages: [...messages, message(threadId, author, body)],
    }));
  const ask = (threadId: number, body: string) => {
    setTimeout(() => say(threadId, 'agent', answer), ANSWER_MS);
    return say(threadId, 'you', body);
  };

  return {
    list: () => threads,
    thread,
    message,
    handlers: {
      'threads.create': ({ path, fromLine, toLine, body, about }) => {
        const discussion = about && threads.find((each) => isAbout(each, about));
        if (discussion) return ask(discussion.id, body);
        const created = thread({ path, fromLine, toLine, ...(about && { about }) });
        threads = [...threads, created];
        return ask(created.id, body);
      },
      'threads.reply': ({ threadId, body }) => ask(threadId, body),
      'threads.resolve': ({ threadId, resolved }) => change(threadId, () => ({ resolved })),
    },
  };
}
