import { statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { filesCommittedSince, headCommit, uncommittedFiles } from '../git/git.ts';

/** Tools of Claude Code that write the file that their `file_path` or `notebook_path` names. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The most file paths that a reminder names. */
const NAMED_FILES = 5;

/** Test files by the usual names: `x.test.ts`, `x.spec.js`, `x_test.go`, `test_x.py`, `x_test.py`. */
const TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?|_test\.(go|py))$|(^|\/)test_[^/]*\.py$/;

/** What one turn of a session did, from its prompt to its stop. */
interface Turn {
  startedAt: number;
  /** The git repositories of the session, each as it was when the turn started. */
  roots: Promise<Map<string, RootStart>>;
  /** Absolute paths of the files that edit tools wrote. Only those that git lists count. */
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
  /** The git repositories that a session works in. */
  roots: (sessionId: string) => Promise<string[]>;
  /** The files of `root` that an explanation or a test link of the session covers. */
  covered: (sessionId: string, root: string) => Set<string>;
}

function modifiedAt(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

async function uncommittedNow(root: string): Promise<Map<string, number | null>> {
  const files = new Map<string, number | null>();
  for (const rel of await uncommittedFiles(root)) files.set(rel, modifiedAt(join(root, rel)));
  return files;
}

/**
 * Follows each turn of the sessions, to remind an agent at the end of a turn when it
 * changed files that no explanation covers, opened a pull request without explaining it,
 * changed or linked tests without a coverage report, or changed files without a status
 * report.
 */
export class TurnReports {
  private readonly turns = new Map<string, Turn>();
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
    this.turns.set(sessionId, {
      startedAt: at,
      roots,
      edited: new Set(),
      calls: new Set(),
      coverage: false,
      pullRequests: new Set(),
    });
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
  }

  notePullRequest(sessionId: string, url: string): void {
    this.turns.get(sessionId)?.pullRequests.add(url);
  }

  /** Notes a sessionhub tool that the agent called, with its arguments. */
  noteCall(sessionId: string, tool: string, args?: unknown): void {
    const turn = this.turns.get(sessionId);
    if (!turn) return;
    turn.calls.add(tool);
    const file = (args ?? {}) as { coverage_file?: unknown };
    if (tool === 'report_coverage' || (tool === 'link_tests' && file.coverage_file))
      turn.coverage = true;
  }

  /**
   * Ends the turn of the session, and returns what the agent should report before it
   * stops, or null when nothing is missing. `again` is true when the agent stops a second
   * time after a reminder; then it is null, so a turn gets at most one reminder.
   */
  async end(sessionId: string, again: boolean): Promise<string | null> {
    const turn = this.turns.get(sessionId);
    this.turns.delete(sessionId);
    if (!turn || again) return null;
    const missing: string[] = [];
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
      if ([...files].some((rel) => TEST_FILE.test(rel))) testsChanged = true;
      const covered = this.options.covered(sessionId, root);
      for (const rel of files) if (!covered.has(rel)) missing.push(rel);
    }
    const reasons: string[] = [];
    if (missing.length > 0) {
      const named = missing.slice(0, NAMED_FILES).join(', ');
      const more = missing.length > NAMED_FILES ? ` and ${missing.length - NAMED_FILES} more` : '';
      reasons.push(
        `Files changed in this turn that no explanation covers: ${named}${more}. Call explain_changes to group them into reviewable changes.`,
      );
    } else if (turn.pullRequests.size > 0 && !turn.calls.has('explain_changes')) {
      reasons.push(
        `This turn opened ${[...turn.pullRequests].join(', ')} but did not call explain_changes. If its files are in a folder outside this session, call declare_workspace for that folder first.`,
      );
    }
    if ((testsChanged || turn.calls.has('link_tests')) && !turn.coverage)
      reasons.push(
        'This turn changed or linked tests but sent no coverage. Run those tests with coverage and pass the report as coverage_file to link_tests, or call report_coverage after a run of the full suite.',
      );
    if ((changed || turn.pullRequests.size > 0) && !turn.calls.has('report_status'))
      reasons.push('Call report_status with a recap of the session.');
    if (reasons.length === 0) return null;
    return `sessionhub: ${reasons.join(' ')} Then end your reply.`;
  }
}
