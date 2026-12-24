import {
  AUTO_FIX_AUTHOR,
  defaultConfig,
  type Activity,
  type ChangeFile,
  type GitView,
  type Message,
  type Overview,
  type Terminal,
  type Thread,
} from '@sessionhub/protocol';
import type { FakeBridge, FakeHandlers } from '../../../demo/fake-bridge.ts';
import { cartFiles, cartWorkspace } from './cart-code.ts';
import {
  ANSWERS,
  CART,
  FIXED_COMMENT,
  PULL_REQUEST,
  STOREFRONT,
  cartArtifacts,
  cartStatus,
  demoPullRequest,
  demoSessions,
  launcherEntries,
} from './story.ts';
import { answerLines, cartScreen, resultLines } from './terminal.ts';

/** How long the agent takes for an answer. */
const ANSWER_MS = 1_000;

const TERMINAL = 'demo-terminal';
const AGENT = 'Claude';

const agentTerminal: Terminal = {
  id: TERMINAL,
  sessionId: CART,
  kind: 'agent',
  title: 'claude',
  cwd: STOREFRONT,
  alive: true,
  usesClaude: true,
};

/** The demo data of the sessions tour. An answer or a comment of the user changes it. */
export function sessionsWorld(emit: FakeBridge['emit']): FakeHandlers {
  const now = Date.now();
  let sessions = demoSessions(now);
  let answer: string | null = null;
  let screen = cartScreen;
  let threads: Thread[] = [];
  let workspace = cartWorkspace;
  let lastId = 100;
  const nextId = () => ++lastId;

  const event = (minutes: number, text: string, kind: Activity['kind'] = 'event'): Activity => ({
    id: nextId(),
    sessionId: CART,
    at: now - minutes * 60_000,
    text,
    tone: 'info',
    kind,
  });
  let activity = [
    event(14, 'Fixed a review comment on #214'),
    event(48, 'Opened pull request #214'),
    event(95, 'Shoppers lose their cart when they sign in. Find out why and fix it.', 'message'),
  ];

  const message = (
    threadId: number,
    author: 'you' | 'agent',
    body: string,
    patch: Partial<Message> = {},
  ): Message => ({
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
  const newThread = (patch: Partial<Thread>): Thread => ({
    id: nextId(),
    sessionId: CART,
    root: STOREFRONT,
    path: '',
    fromLine: null,
    toLine: null,
    resolved: false,
    host: null,
    fix: false,
    createdAt: now,
    messages: [],
    ...patch,
  });
  const fixed = newThread({
    path: 'src/cart/merge-carts.ts',
    resolved: true,
    host: {
      host: 'github',
      hostName: 'GitHub',
      prUrl: PULL_REQUEST.url,
      threadId: FIXED_COMMENT.threadId,
      outdated: false,
    },
  });
  fixed.messages = [
    message(fixed.id, 'you', `Auto-fix sent this to ${AGENT}.`, {
      authorName: AUTO_FIX_AUTHOR,
      at: now - 20 * 60_000,
    }),
    message(
      fixed.id,
      'agent',
      'You are right. The quantity now stops at the stock that is left, and a test covers it. Fixed in 7c1e0b4.',
      { at: now - 14 * 60_000, postedToHost: true },
    ),
  ];

  const cart = () => sessions.find(({ id }) => id === CART)!;
  const print = (data: string) => {
    screen += data;
    emit('terminal.data', { terminalId: TERMINAL, data });
  };
  const changeCart = (patch: Partial<ReturnType<typeof cart>>) => {
    sessions = sessions.map((session) =>
      session.id === CART ? { ...session, ...patch, updatedAt: Date.now() } : session,
    );
    emit('changed', { topic: 'sessions', sessionId: CART });
    emit('changed', { topic: 'overview', sessionId: CART });
  };
  const say = (threadId: number, author: 'you' | 'agent', body: string): Thread => {
    threads = threads.map((thread) =>
      thread.id === threadId
        ? { ...thread, messages: [...thread.messages, message(threadId, author, body)] }
        : thread,
    );
    emit('changed', { topic: 'changes', sessionId: CART });
    return threads.find(({ id }) => id === threadId)!;
  };
  const comment = (threadId: number, body: string): Thread => {
    setTimeout(
      () =>
        say(
          threadId,
          'agent',
          'This answer is part of the demo. In your own session, the agent changes the code or answers here.',
        ),
      ANSWER_MS,
    );
    return say(threadId, 'you', body);
  };

  return {
    'config.get': defaultConfig,
    'install.status': () => [],
    'restart.status': () => ({ safe: true, midTurn: [], live: sessions, needsReopen: [] }),
    'projects.list': () => [],
    'sessions.list': () => sessions,
    'launcher.search': () => launcherEntries,
    'worktrees.list': () => [],
    'overview.get': (): Overview => ({
      session: cart(),
      status: cartStatus(now, answer),
      lastMessage: null,
      children: [],
      artifacts: cartArtifacts(now),
      activity,
    }),
    'terminals.list': () => [agentTerminal],
    'terminals.attach': () => ({ buffer: screen }),
    'terminals.detach': () => null,
    'terminals.resize': () => null,
    // The demo terminal takes no input.
    'terminals.write': () => null,
    'files.locate': () => [],
    'changes.get': () => ({ sessionId: CART, workspaces: [workspace], threads }),
    'files.setReviewed': ({ path, reviewed }) => {
      const mark = (file: ChangeFile) => (file.path === path ? { ...file, reviewed } : file);
      workspace = {
        ...workspace,
        changes: workspace.changes.map((change) => ({ ...change, files: change.files.map(mark) })),
      };
      emit('changed', { topic: 'changes', sessionId: CART });
      return null;
    },
    'files.openInEditor': () => {
      throw new Error(
        'The demo has no files on your disk. In your own session, this opens your editor.',
      );
    },
    'files.read': ({ path }) => ({ content: cartFiles.get(path) ?? '' }),
    'git.get': (): GitView => ({
      items: [demoPullRequest(now)],
      hosts: [
        { host: 'github', hostName: 'GitHub', error: null, rateLimitedUntil: null, readAt: now },
      ],
      threads: [fixed],
    }),
    'sessions.choose': ({ option }) => {
      const chosen = ANSWERS[option];
      if (chosen === undefined || answer !== null) return false;
      answer = chosen;
      activity = [{ ...event(0, chosen, 'message'), at: Date.now() }, ...activity];
      print(answerLines(chosen));
      changeCart({
        state: 'working',
        attention: null,
        attentionKind: null,
        attentionOptions: null,
      });
      setTimeout(() => {
        print(resultLines(chosen));
        changeCart({ state: 'idle' });
      }, ANSWER_MS);
      return true;
    },
    'threads.create': ({ root, path, fromLine, toLine, body }) => {
      const thread = newThread({ root, path, fromLine, toLine, createdAt: Date.now() });
      threads = [...threads, thread];
      return comment(thread.id, body);
    },
    'threads.reply': ({ threadId, body }) => comment(threadId, body),
    'threads.resolve': ({ threadId, resolved }) => {
      threads = threads.map((thread) =>
        thread.id === threadId ? { ...thread, resolved } : thread,
      );
      emit('changed', { topic: 'changes', sessionId: CART });
      return threads.find(({ id }) => id === threadId)!;
    },
  };
}
