import {
  AUTO_FIX_AUTHOR,
  defaultConfig,
  type Activity,
  type ChangeFile,
  type GitView,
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
import { AGENT, ANSWER_MS, demoThreads } from './threads.ts';

const TERMINAL = 'demo-terminal';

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
export function sessionsWorld(emit: FakeBridge['emit'], initial: Thread[] = []): FakeHandlers {
  const now = Date.now();
  let sessions = demoSessions(now);
  let answer: string | null = null;
  let screen = cartScreen;
  let workspace = cartWorkspace;
  let lastId = 0;
  const threads = demoThreads({
    sessionId: CART,
    root: STOREFRONT,
    answer:
      'This answer is part of the demo. In your own session, the agent changes the code or answers here.',
    emit,
    initial,
  });

  const event = (minutes: number, text: string, kind: Activity['kind'] = 'event'): Activity => ({
    id: ++lastId,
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

  const fixed = threads.thread({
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
    threads.message(fixed.id, 'you', `Auto-fix sent this to ${AGENT}.`, {
      authorName: AUTO_FIX_AUTHOR,
      at: now - 20 * 60_000,
    }),
    threads.message(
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
    'changes.get': () => ({ sessionId: CART, workspaces: [workspace], threads: threads.list() }),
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
    ...threads.handlers,
  };
}
