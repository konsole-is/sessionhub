import { statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { filesChangedSince, headCommit, uncommittedFiles } from '../git/git.ts';

/** Tools of Claude Code that write the file that their `file_path` or `notebook_path` names. */
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The most file paths that a reminder names. */
const NAMED_FILES = 5;

/** What one turn of a session did, from its prompt to its stop. */
interface Turn {
  startedAt: number;
  /** The git repositories of the session, each with its HEAD commit when the turn started. */
  heads: Promise<Map<string, string | null>>;
  /** Absolute paths of the files that edit tools wrote. */
  edited: Set<string>;
  /** The sessionhub tools that the agent called. */
  calls: Set<string>;
  /** Pull requests that the agent opened. */
  pullRequests: Set<string>;
}

export interface TurnReportsOptions {
  /** The git repositories that a session works in. */
  roots: (sessionId: string) => Promise<string[]>;
  /** The files of `root` that an explanation or a test link of the session covers. */
  covered: (sessionId: string, root: string) => Set<string>;
}

function isInside(root: string, path: string): string | null {
  const rel = relative(root, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null;
}

function modifiedSince(path: string, at: number): boolean {
  try {
    return statSync(path).mtimeMs >= at;
  } catch {
    // A deleted file is a change too.
    return true;
  }
}

/**
 * Follows each turn of the sessions, to remind an agent at the end of a turn when it
 * changed files that no explanation covers, opened a pull request without explaining it,
 * or changed files without a status report.
 */
export class TurnReports {
  private readonly turns = new Map<string, Turn>();
  private readonly options: TurnReportsOptions;

  constructor(options: TurnReportsOptions) {
    this.options = options;
  }

  /** Starts a turn of the session at the time `at` of its prompt. */
  start(sessionId: string, at: number): void {
    const heads = this.options.roots(sessionId).then(async (roots) => {
      const found = new Map<string, string | null>();
      for (const root of roots) found.set(root, await headCommit(root));
      return found;
    });
    // A failure leaves the turn without commits to compare; it must not reject unseen.
    heads.catch(() => {});
    this.turns.set(sessionId, {
      startedAt: at,
      heads,
      edited: new Set(),
      calls: new Set(),
      pullRequests: new Set(),
    });
  }

  /** Notes a tool that the agent ran, with its input. */
  noteTool(sessionId: string, toolName: string | undefined, input: unknown): void {
    const turn = this.turns.get(sessionId);
    if (!turn || !toolName || !EDIT_TOOLS.has(toolName)) return;
    const fields = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown };
    const path = fields.file_path ?? fields.notebook_path;
    if (typeof path === 'string' && isAbsolute(path)) turn.edited.add(path);
  }

  notePullRequest(sessionId: string, url: string): void {
    this.turns.get(sessionId)?.pullRequests.add(url);
  }

  /** Notes a sessionhub tool that the agent called. */
  noteCall(sessionId: string, tool: string): void {
    this.turns.get(sessionId)?.calls.add(tool);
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
    const heads = await turn.heads.catch(() => new Map<string, string | null>());
    for (const [root, head] of heads) {
      const files = new Set<string>();
      for (const path of turn.edited) {
        const rel = isInside(root, path);
        if (rel) files.add(rel);
      }
      for (const rel of await uncommittedFiles(root))
        if (modifiedSince(join(root, rel), turn.startedAt)) files.add(rel);
      const now = await headCommit(root);
      if (head && now && now !== head)
        for (const rel of await filesChangedSince(root, head)) files.add(rel);
      if (files.size > 0) changed = true;
      const covered = this.options.covered(sessionId, root);
      for (const rel of files) if (!covered.has(rel)) missing.push(rel);
    }
    const reasons: string[] = [];
    if (missing.length > 0) {
      const named = missing.slice(0, NAMED_FILES).join(', ');
      const more = missing.length > NAMED_FILES ? ` and ${missing.length - NAMED_FILES} more` : '';
      reasons.push(
        `This turn changed files that no explanation covers: ${named}${more}. Call explain_changes to group them into reviewable changes.`,
      );
    } else if (turn.pullRequests.size > 0 && !turn.calls.has('explain_changes')) {
      reasons.push(
        `This turn opened ${[...turn.pullRequests].join(', ')} but did not call explain_changes. If its files are in a folder outside this session, call declare_workspace for that folder first.`,
      );
    }
    if ((changed || turn.pullRequests.size > 0) && !turn.calls.has('report_status'))
      reasons.push('Call report_status with a recap of the session.');
    if (reasons.length === 0) return null;
    return `sessionhub: ${reasons.join(' ')} Then end your reply.`;
  }
}
