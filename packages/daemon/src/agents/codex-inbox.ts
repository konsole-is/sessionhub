import { execFile } from 'node:child_process';
import type { AgentInbox, OpenInbox } from './agent-inbox.ts';

const QUEUE_MS = 10_000;

export interface CodexInboxOptions {
  /** The Codex program. */
  program: string;
  /** The id of the Codex session. */
  threadId: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * The message queue of a Codex session. An idle session starts a turn with a message within
 * about 10 seconds, and a busy one after its turn.
 */
export class CodexInbox implements AgentInbox {
  private readonly options: CodexInboxOptions;

  constructor(options: CodexInboxOptions) {
    this.options = options;
  }

  async open(): Promise<OpenInbox> {
    return { send: (text) => this.send(text), close: () => {} };
  }

  private send(text: string): Promise<boolean> {
    const { program, threadId, cwd, env } = this.options;
    // With `=`, a message that starts with a dash is not read as an option.
    const args = ['queue', `--thread=${threadId}`, `--message=${text}`];
    return new Promise((resolve) => {
      execFile(program, args, { cwd, env, timeout: QUEUE_MS }, (error) => {
        if (error)
          process.stderr.write(
            `codex queue failed: ${error.message.split('\n', 1)[0]!.slice(0, 200)}\n`,
          );
        resolve(!error);
      });
    });
  }
}
