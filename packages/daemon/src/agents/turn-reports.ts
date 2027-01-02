import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { ProjectDecision } from '@sessionhub/protocol';
import { filesCommittedSince, headCommit, uncommittedFiles, withGitSignal } from '../git/git.ts';
import { ProjectUpdates } from '../projects/project-updates.ts';
import { changedDocuments, type SharedDocument } from '../projects/shared-documents.ts';
import type { SessionRecord, Store } from '../store/store.ts';
import { PROJECT_UPDATE_TOOLS } from './project-skill.ts';
import { END_TURN_CHOICES } from './skill.ts';

/** Tools of Claude Code that write the file that their `file_path` or `notebook_path` names. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The most file paths that a reminder names. */
const NAMED_FILES = 5;

/** How long the end of a turn waits for the work of earlier turns, by default. */
const EARLIER_WORK_MS = 1200;

const dependencyWaitKey = (sessionId: string) => 'dependency-wait:' + sessionId;
const decisionWaitKey = (sessionId: string) => 'decision-wait:' + sessionId;
const wakeKey = (sessionId: string) => 'project-wake:' + sessionId;

/** Test files by the usual names: `x.test.ts`, `x.spec.js`, `x_test.go`, `test_x.py`, `x_test.py`. */
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?|_test\.(go|py))$|(^|\/)test_[^/]*\.py$/;

/** What one turn of a session did, from its prompt to its stop. */
interface Turn {
  startedAt: number;
  /** The git repositories of the session, each as it was when the turn started. */
  roots: Promise<Map<string, RootStart>>;
  /** Absolute paths of the files that edit tools wrote, also those that git does not list. */
  edited: Set<string>;
  /** The sessionhub tools that the agent called. */
  calls: Set<string>;
  /** Whether the agent sent a coverage report, with a test link or alone. */
  coverage: boolean;
  /** Pull requests that the agent opened. */
  pullRequests: Set<string>;
}

/** A git repository at the start of a turn. */
interface RootStart {
  head: string | null;
  /** Each uncommitted file with its modification time, null for a deleted file. */
  uncommitted: Map<string, number | null>;
}

export interface TurnReportsOptions {
  store?: Store;
  /** The git repositories that a session works in. */
  roots: (sessionId: string) => Promise<string[]>;
  /** The files of `root` that an explanation or a test link of the session covers. */
  covered: (sessionId: string, root: string) => Set<string>;
  /** The test files of `root` that a test link of the session holds. */
  linkedTests: (sessionId: string, root: string) => Set<string>;
  /**
   * The files that no explanation covers in each folder whose changes are all the
   * session's own work, such as a worktree that it made, whatever turn changed them.
   * Without it, a reminder names only the files of the turn.
   */
  earlierWork?: (sessionId: string) => Promise<Map<string, string[]>>;
  /** How long the end of a turn waits for earlierWork. After that, its git calls stop. */
  earlierWorkMs?: number | undefined;
  /**
   * True for a session that reads and does not change files, such as a review session. Its
   * reminder asks only for end_turn, because the files of its folders are not its own work.
   */
  readsOnly?: (sessionId: string) => boolean;
  /**
   * The shared documents of the project of the session, or null for a session without a
   * project that has a published design.
   */
  sharedDocuments?: (sessionId: string) => SharedDocument[] | null;
}

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** The choices of end_turn, as a reminder names them. */
export { END_TURN_CHOICES };

/**
 * What the agent said with end_turn: whether it waits for an answer, on outside work, or
 * for nothing, or finished the work, with the question or the line about the work.
 */
export interface TurnEnd {
  waitingFor: 'answer' | 'nothing' | 'external' | 'done';
  question: string | null;
  decisionConversationId?: string;
  decisionTerminalId?: string;
  decisionQuestion?: { projectId: string; decisionId: string };
  waitingOn: string | null;
  /** The held step whose prerequisites alone delay this turn. */
  dependencyStepId?: string;
  delegatedDecision?: { projectId: string; id: string; revision: number };
  dependencyWait?: { conversationId: string; waitingSince: number };
  resumeSubmitted?: true;
  /** The short answers that the owner can pick with a button, or null for none. */
  options: string[] | null;
}

async function uncommittedNow(root: string): Promise<Map<string, number | null>> {
  const files = new Map<string, number | null>();
  for (const rel of await uncommittedFiles(root)) files.set(rel, modifiedAt(join(root, rel)));
  return files;
}

/**
 * Follows each turn of the sessions, to remind an agent at the end of a turn when it
 * changed files that no explanation covers, opened a pull request without explaining it,
 * changed test files that no test link holds, changed or linked tests without a coverage
 * report, changed files without a status report, or did not call end_turn. It also keeps
 * what the agent said with end_turn until its next turn starts.
 */
export class TurnReports {
  private readonly turns = new Map<string, Turn>();
  /** The files of earlier turns that a reminder named, by session, as "root\0path". */
  private readonly named = new Map<string, Set<string>>();
  /**
   * The end_turn choice of each session. It is kept apart from the turn, because the agent
   * can call end_turn after a reminder, when the turn already ended.
   */
  private readonly ends = new Map<string, TurnEnd>();
  /**
   * The sessions whose question the owner answered, while no turn since then changed files
   * or recorded a change in the project.
   */
  private readonly answered = new Set<string>();
  /** The comments of each session with an answer of the owner that the agent may not know yet. */
  private readonly unread = new Map<string, Set<number>>();
  /** The sessions whose last reminder asks about the answer of the owner. */
  private readonly asking = new Set<string>();
  /** The turn of each session that started last, also after it ended. */
  private readonly latest = new Map<string, Turn>();
  private readonly options: TurnReportsOptions;

  constructor(options: TurnReportsOptions) {
    this.options = options;
  }

  /**
   * Starts a turn of the session at the time `at` of its prompt. The promise settles when
   * the state of the repositories at the start is read, and it never rejects.
   */
  start(sessionId: string, at: number): Promise<void> {
    const roots = this.options.roots(sessionId).then(async (found) => {
      const starts = new Map<string, RootStart>();
      for (const root of found)
        starts.set(root, { head: await headCommit(root), uncommitted: await uncommittedNow(root) });
      return starts;
    });
    // A failure leaves the turn with nothing to compare; it must not reject unseen.
    roots.catch(() => {});
    const unread = this.unread.get(sessionId)?.size;
    if (unread || this.ends.get(sessionId)?.waitingFor === 'answer') this.answered.add(sessionId);
    this.unread.delete(sessionId);
    this.clearEnd(sessionId);
    const turn: Turn = {
      startedAt: at,
      roots,
      edited: new Set(),
      calls: new Set(),
      coverage: false,
      pullRequests: new Set(),
    };
    this.turns.set(sessionId, turn);
    this.latest.set(sessionId, turn);
    return roots.then(
      () => {},
      () => {},
    );
  }

  /** Notes a tool that the agent ran, with its input. */
  noteTool(sessionId: string, toolName: string | undefined, input: unknown): void {
    const turn = this.turns.get(sessionId);
    if (!turn || !toolName || !EDIT_TOOLS.has(toolName)) return;
    const fields = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
    const path = fields.file_path ?? fields.notebook_path;
    if (typeof path === 'string' && isAbsolute(path)) turn.edited.add(path);
  }

  /** Forgets the turn of a session that ended without a stop. */
  forget(sessionId: string): void {
    this.turns.delete(sessionId);
    this.latest.delete(sessionId);
    this.named.delete(sessionId);
    this.clearEnd(sessionId);
  }

  clearEnd(sessionId: string, keepNextTurn = false): void {
    this.options.store?.setValue(dependencyWaitKey(sessionId), null);
    this.options.store?.setValue(decisionWaitKey(sessionId), null);
    const wake = keepNextTurn && this.options.store?.value(wakeKey(sessionId));
    if (!wake || !JSON.parse(wake).nextTurn) this.options.store?.setValue(wakeKey(sessionId), null);
    this.ends.delete(sessionId);
  }

  /** Call the returned function on a definite refusal. A lost reply can still start a turn. */
  reserveWake(session: SessionRecord, feedbackBatch?: string): () => void {
    const { store } = this.options;
    const { id, agentSessionId, waitingSince } = session;
    const key = wakeKey(id);
    const marker = JSON.stringify({
      attempt: randomUUID(),
      agentSessionId,
      waitingSince,
      feedbackBatch,
      nextTurn: session.state === 'working',
    });
    store?.setValue(key, marker);
    return () => {
      if (store?.value(key) === marker) store.setValue(key, null);
    };
  }

  hasSubmittedWake(session: SessionRecord, batch?: string | null): boolean {
    return !!this.submittedWakeId(session, batch);
  }

  submittedWakeId(session: SessionRecord, batch?: string | null): string | undefined {
    const { store } = this.options;
    const key = wakeKey(session.id);
    const saved = store?.value(key);
    if (!saved) return;
    const {
      attempt,
      agentSessionId,
      waitingSince,
      feedbackBatch = null,
      nextTurn,
    } = JSON.parse(saved);
    if (
      agentSessionId === session.agentSessionId &&
      (nextTurn
        ? session.state !== 'ended' && session.state !== 'archived'
        : waitingSince === session.waitingSince &&
          (session.state === 'idle' ||
            session.state === 'waiting' ||
            session.state === 'needs_you'))
    )
      return batch === undefined || batch === feedbackBatch ? attempt : undefined;
    store?.setValue(key, null);
  }

  /** Only a Stop that ends the turn can establish a wait across restarts. */
  saveDependencyWait(sessionId: string): void {
    const end = this.ends.get(sessionId);
    if ((!end?.dependencyStepId && !end?.delegatedDecision) || end.dependencyWait) return;
    const session = this.options.store?.getSession(sessionId);
    if (session?.state !== 'waiting' || !session.agentSessionId || session.waitingSince == null)
      return;
    end.dependencyWait = {
      conversationId: session.agentSessionId,
      waitingSince: session.waitingSince,
    };
    this.setResumeSubmitted(sessionId, end, false);
  }

  /** Stale delivery callbacks must leave a later turn's wait intact. */
  setResumeSubmitted(sessionId: string, end: TurnEnd, submitted: boolean): void {
    if (this.ends.get(sessionId) !== end) return;
    if (submitted) end.resumeSubmitted = true;
    else delete end.resumeSubmitted;
    if (end.dependencyWait)
      this.options.store?.setValue(dependencyWaitKey(sessionId), JSON.stringify(end));
  }

  private dependencyWait(sessionId: string): TurnEnd | null {
    const current = this.ends.get(sessionId);
    if (current && !current.dependencyWait) return current;
    const { store } = this.options;
    if (!store) return null;
    const saved = current ? null : store.value(dependencyWaitKey(sessionId));
    const end = current ?? (saved && (JSON.parse(saved) as TurnEnd));
    if (!end) return null;
    const session = store.getSession(sessionId);
    if (
      !end.dependencyWait ||
      session?.state !== 'waiting' ||
      session.agentSessionId !== end.dependencyWait.conversationId ||
      session.waitingSince !== end.dependencyWait.waitingSince
    ) {
      this.clearEnd(sessionId, true);
      return null;
    }
    return end;
  }

  waitsForDependencies(sessionId: string): boolean {
    const end = this.dependencyWait(sessionId);
    return !!(end?.dependencyStepId || end?.delegatedDecision);
  }

  hasSubmittedResume(sessionId: string): boolean {
    return !!this.dependencyWait(sessionId)?.resumeSubmitted;
  }

  /** The reopened agent must confirm its conversation before the wait can resume. */
  restoreDependencyWait(sessionId: string, conversationId: unknown): boolean {
    if (!conversationId || this.ends.has(sessionId)) return false;
    const end = this.dependencyWait(sessionId);
    if (!end || end.resumeSubmitted || end.dependencyWait?.conversationId !== conversationId)
      return false;
    this.ends.set(sessionId, end);
    return true;
  }

  /**
   * Drops a "done" choice of the session, for a Stop that the daemon blocks: the agent goes
   * on with its work, so it must say "done" again. True when there was one to drop.
   */
  dropDone(sessionId: string): boolean {
    if (this.ends.get(sessionId)?.waitingFor !== 'done') return false;
    this.ends.delete(sessionId);
    return true;
  }

  private matchesDecisionWait(end: TurnEnd, session: SessionRecord | null) {
    if (!session || session.projectId !== end.decisionQuestion?.projectId) return false;
    if (end.decisionConversationId) return end.decisionConversationId === session.agentSessionId;
    return (
      !session.agentSessionId &&
      !!end.decisionTerminalId &&
      end.decisionTerminalId === this.options.store?.agentTerminal(session.id)?.id
    );
  }

  /** The current turn's report, or null. Approval changes a linked wait to "nothing". */
  turnEnd(sessionId: string): TurnEnd | null {
    const end = this.ends.get(sessionId);
    if (
      end?.decisionQuestion &&
      !this.matchesDecisionWait(end, this.options.store?.getSession(sessionId) ?? null)
    )
      return null;
    return end ?? null;
  }

  /** Bind the launch's waits and approvals with its first hook. Apply the result after commit. */
  bindDecisionConversation(sessionId: string, conversationId: string) {
    const { store } = this.options;
    const terminalId = store?.agentTerminal(sessionId)?.id;
    if (!store || !terminalId) return;
    new ProjectUpdates(store).bindAnswers(sessionId, terminalId, conversationId);
    const end = this.ends.get(sessionId);
    if (end?.decisionTerminalId !== terminalId) return;
    const bound = { ...end, decisionConversationId: conversationId };
    delete bound.decisionTerminalId;
    store.setValue(decisionWaitKey(sessionId), JSON.stringify(bound));
    return () => this.ends.set(sessionId, bound);
  }

  restoreDecisionWait(session: SessionRecord): void {
    const key = decisionWaitKey(session.id);
    const saved = this.options.store?.value(key);
    if (!saved) return;
    const end: TurnEnd = JSON.parse(saved);
    if (
      this.matchesDecisionWait(end, session) &&
      session.state !== 'ended' &&
      session.state !== 'archived'
    )
      this.ends.set(session.id, end);
    else this.options.store?.setValue(key, null);
  }

  /** Save the answer with the decision. Apply it to the live turn only after commit. */
  prepareDecisionAnswer(projectId: string, decision: ProjectDecision) {
    const id = decision.sessionId;
    if (!id || !decision.outcome || !decision.affected.includes(id)) return null;
    const end = this.turnEnd(id);
    const { store } = this.options;
    if (
      !store ||
      end?.decisionQuestion?.projectId !== projectId ||
      end.decisionQuestion.decisionId !== decision.id
    )
      return null;
    const session = store.getSession(id);
    if (session?.projectId !== projectId) return null;
    // An approval can arrive before Stop. In that case the agent must never show the question.
    const answer: TurnEnd = {
      waitingFor: 'nothing',
      question: null,
      options: null,
      waitingOn: null,
    };
    store.setValue(decisionWaitKey(id), null);
    if (
      session.state === 'needs_you' &&
      session.attentionKind === 'question' &&
      (session.attention === end.question ||
        session.attention === end.question?.replace(/\s+/g, ' '))
    )
      store.updateSession(id, { state: 'idle', attention: null });
    return { id, commit: () => this.ends.set(id, answer) };
  }

  /** earlierWork of the session, or an empty map when it fails or is too slow. */
  private async earlierWork(sessionId: string): Promise<Map<string, string[]>> {
    const read = this.options.earlierWork;
    if (!read) return new Map();
    const none = new Map<string, string[]>();
    const limit = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Map<string, string[]>>((done) => {
      timer = setTimeout(() => {
        limit.abort();
        done(none);
      }, this.options.earlierWorkMs ?? EARLIER_WORK_MS).unref();
    });
    try {
      return await Promise.race([withGitSignal(limit.signal, () => read(sessionId)), late]);
    } catch {
      return none;
    } finally {
      clearTimeout(timer);
    }
  }

  notePullRequest(sessionId: string, url: string): void {
    this.turns.get(sessionId)?.pullRequests.add(url);
  }

  /**
   * Notes that the owner answered a question of the session on the comment `commentId`. The
   * answer counts for the turn in which the agent replies or asks on that comment, or else for the
   * next one.
   */
  ownerAnswered(sessionId: string, commentId: number): void {
    const unread = this.unread.get(sessionId) ?? new Set();
    this.unread.set(sessionId, unread.add(commentId));
  }

  /** Notes a sessionhub tool that the agent called, with its arguments. */
  noteCall(sessionId: string, tool: string, args?: unknown): void {
    if (tool === 'end_turn') {
      this.clearEnd(sessionId, true);
      const said = (args ?? {}) as {
        waiting_for?: unknown;
        question?: unknown;
        waiting_on?: unknown;
        decision_id?: unknown;
        dependency_step_id?: unknown;
        delegated_decision_id?: unknown;
        options?: unknown;
      };
      const waitingFor =
        said.waiting_for === 'answer' ||
        said.waiting_for === 'external' ||
        said.waiting_for === 'done'
          ? said.waiting_for
          : 'nothing';
      const decisionId = typeof said.decision_id === 'string' && said.decision_id.trim();
      const session = decisionId ? this.options.store?.getSession(sessionId) : null;
      const end: TurnEnd = {
        waitingFor,
        ...(session?.projectId && decisionId && waitingFor === 'answer'
          ? {
              decisionQuestion: { projectId: session.projectId, decisionId },
              ...(session.agentSessionId
                ? { decisionConversationId: session.agentSessionId }
                : { decisionTerminalId: this.options.store?.agentTerminal(sessionId)?.id }),
            }
          : {}),
        question: typeof said.question === 'string' ? said.question.trim() : null,
        waitingOn: typeof said.waiting_on === 'string' ? said.waiting_on.trim() : null,
        ...(waitingFor === 'external' && typeof said.dependency_step_id === 'string'
          ? { dependencyStepId: said.dependency_step_id.trim() }
          : {}),
        options:
          Array.isArray(said.options) && said.options.length > 0
            ? said.options.map((option) => String(option).trim())
            : null,
      };
      if (waitingFor === 'external' && typeof said.delegated_decision_id === 'string') {
        const { store } = this.options;
        const projectId = store?.projectOfSession(sessionId);
        const id = said.delegated_decision_id.trim();
        const decision =
          projectId && store?.projectDesign(projectId)?.decisions.find((d) => d.id === id);
        if (projectId && decision)
          end.delegatedDecision = { projectId, id, revision: decision.revision };
      }
      if (end.decisionConversationId || end.decisionTerminalId)
        this.options.store?.setValue(decisionWaitKey(sessionId), JSON.stringify(end));
      this.ends.set(sessionId, end);
    }
    if (PROJECT_UPDATE_TOOLS.has(tool)) this.answered.delete(sessionId);
    // After a reminder, the agent goes on in a turn that already ended here.
    const turn = this.latest.get(sessionId);
    if (!turn) return;
    turn.calls.add(tool);
    const input = (args ?? {}) as { coverage_file?: unknown; comment_id?: unknown };
    const read =
      tool === 'resolve_owner_question' ||
      ((tool === 'reply_to_comment' || tool === 'ask_owner') &&
        this.unread.get(sessionId)?.delete(Number(input.comment_id)));
    if (read && !recorded(turn)) this.answered.add(sessionId);
    if (tool === 'report_coverage' || (tool === 'link_tests' && input.coverage_file))
      turn.coverage = true;
  }

  /**
   * Ends the turn of the session, and returns what the agent should report before it
   * stops, or null when nothing is missing. It also names the files of earlier turns that
   * earlierWork lists, each file once in the life of the session. `again` is true when the
   * agent stops a second time after a reminder; then it is null, so a turn gets at most one
   * reminder.
   */
  async end(sessionId: string, again: boolean): Promise<string | null> {
    const turn = this.turns.get(sessionId);
    this.turns.delete(sessionId);
    if (!turn || again) return null;
    if (this.options.readsOnly?.(sessionId))
      return this.ends.has(sessionId)
        ? null
        : `sessionhub: Call end_turn last: ${END_TURN_CHOICES} Then end your reply.`;
    const earlierWork = this.earlierWork(sessionId);
    const missing: string[] = [];
    const missingKeys = new Set<string>();
    const unlinkedTests: string[] = [];
    const changedPaths: string[] = [];
    let changed = false;
    let testsChanged = false;
    const roots = await turn.roots.catch(() => new Map<string, RootStart>());
    // A repository that joined the session in this turn, such as a worktree that the agent
    // made, holds only changes of this turn.
    for (const root of await this.options.roots(sessionId).catch(() => []))
      if (!roots.has(root)) roots.set(root, { head: null, uncommitted: new Map() });
    for (const [root, start] of roots) {
      // A file counts when the turn changed it: its uncommitted state is new or has a
      // new modification time, or a commit of the turn holds it. A pull, a rebase or a
      // checkout brings commits that a remote branch holds, and they do not count.
      const files = new Set<string>();
      for (const [rel, at] of await uncommittedNow(root)) {
        const edited = turn.edited.has(join(root, rel));
        if (edited || !start.uncommitted.has(rel) || start.uncommitted.get(rel) !== at)
          files.add(rel);
      }
      const now = await headCommit(root);
      if (now && now !== start.head)
        for (const rel of await filesCommittedSince(root, start.head, turn.startedAt))
          files.add(rel);
      if (files.size > 0) changed = true;
      changedPaths.push(...[...files].map((rel) => join(root, rel)));
      const tests = [...files].filter((rel) => TEST_FILE.test(rel));
      if (tests.length > 0) testsChanged = true;
      const linked = this.options.linkedTests(sessionId, root);
      // A deleted test file cannot be linked.
      unlinkedTests.push(...tests.filter((rel) => !linked.has(rel) && existsSync(join(root, rel))));
      const covered = this.options.covered(sessionId, root);
      for (const rel of files)
        if (!covered.has(rel)) {
          missing.push(rel);
          missingKeys.add(`${root}\0${rel}`);
        }
    }
    const named = this.named.get(sessionId) ?? new Set<string>();
    this.named.set(sessionId, named);
    const earlier: string[] = [];
    for (const [root, files] of await earlierWork) {
      const covered = this.options.covered(sessionId, root);
      for (const rel of files) {
        const key = `${root}\0${rel}`;
        if (covered.has(rel) || missingKeys.has(key) || named.has(key)) continue;
        named.add(key);
        earlier.push(rel);
      }
    }
    const reasons: string[] = [];
    if (missing.length > 0) {
      reasons.push(
        `Files changed in this turn that no explanation covers: ${listed(missing)}.${
          earlier.length > 0
            ? ''
            : ' Add them to the groups that read_explanations returns, and send all groups with explain_changes.'
        }`,
      );
    }
    if (earlier.length > 0) {
      reasons.push(
        `Earlier turns changed files that no explanation covers: ${listed(earlier)}. Add them to the groups that read_explanations returns, and send all groups with explain_changes.`,
      );
    } else if (
      missing.length === 0 &&
      turn.pullRequests.size > 0 &&
      !turn.calls.has('explain_changes')
    ) {
      reasons.push(
        `This turn opened ${[...turn.pullRequests].join(', ')} but did not call explain_changes. If its files are in a folder outside this session, call declare_workspace for that folder first.`,
      );
    }
    if (unlinkedTests.length > 0)
      reasons.push(
        `Test files changed in this turn that no test link holds: ${listed(unlinkedTests)}. Call link_tests to link each one to the code file that it tests.`,
      );
    if ((testsChanged || turn.calls.has('link_tests')) && !turn.coverage)
      reasons.push(
        'This turn changed or linked tests but sent no coverage. Run those tests with coverage and pass the report as coverage_file to link_tests, or call report_coverage after a run of the full suite.',
      );
    if (
      (changed || earlier.length > 0 || turn.pullRequests.size > 0) &&
      !turn.calls.has('report_status')
    )
      reasons.push('Call report_status with a recap of the session.');
    reasons.push(...(await this.projectReasons(sessionId, turn, changedPaths)));
    if (!this.ends.has(sessionId)) reasons.push(`Call end_turn last: ${END_TURN_CHOICES}`);
    if (reasons.length === 0) return null;
    return `sessionhub: ${reasons.join(' ')} Then end your reply.`;
  }

  /**
   * Records that the agent got the reminder of its last turn. The daemon can drop a reminder,
   * and the next one then asks again about the answer of the owner.
   */
  reminderSent(sessionId: string): void {
    if (this.asking.delete(sessionId)) this.answered.delete(sessionId);
  }

  /** What the turn can have changed for the other sessions of the project. */
  private async projectReasons(
    sessionId: string,
    turn: Turn,
    changedPaths: string[],
  ): Promise<string[]> {
    const documents = this.options.sharedDocuments?.(sessionId);
    // Git lists no file that it ignores, and none outside a repository.
    const paths = new Set([...changedPaths, ...turn.edited]);
    const differing = documents ? await changedDocuments(paths, documents) : [];
    // The daemon drops the reminder of a turn when a newer one started before it was ready.
    if (this.latest.get(sessionId) !== turn) return [];
    const answered = changedPaths.length > 0 && this.answered.has(sessionId);
    if (!documents) {
      if (answered) this.answered.delete(sessionId);
      return [];
    }
    if (answered) this.asking.add(sessionId);
    else this.asking.delete(sessionId);
    const reasons: string[] = [];
    const opened = turn.pullRequests.size > 0 && !recorded(turn);
    if (answered || opened) {
      const source = [
        ...(answered ? ['the answer of the owner'] : []),
        ...(opened ? ['the pull request of this turn'] : []),
      ].join(' or ');
      reasons.push(
        `Does ${source} change a rule, a dependency or a step that the project does not hold yet? If so, record it now with propose_decision, propose_correction, clarify_design or propose_plan_change. If nothing changed, say so and call no tool for it.`,
      );
    }
    for (const { path, documents: found } of differing) {
      const [first, ...others] = found;
      reasons.push(
        others.length === 0
          ? `This turn changed ${path}, and the project holds another version of a document with that name. If it is the same document, share the new version with share_project_file, file_id "${first!.id}" and expected_version ${first!.version}.`
          : `This turn changed ${path}, and the project holds ${found.length} documents with that name, each with other content. If it is one of them, find its file_id and version under shared_files in read_project, and share the new version with share_project_file.`,
      );
    }
    return reasons;
  }
}

/** Whether the agent recorded a change in the project during the turn. */
function recorded(turn: Turn): boolean {
  return [...turn.calls].some((tool) => PROJECT_UPDATE_TOOLS.has(tool));
}

/** The first NAMED_FILES paths, and how many more there are. */
function listed(paths: string[]): string {
  const more = paths.length > NAMED_FILES ? ` and ${paths.length - NAMED_FILES} more` : '';
  return `${paths.slice(0, NAMED_FILES).join(', ')}${more}`;
}
