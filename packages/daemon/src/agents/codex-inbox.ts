import { execFile, type ExecFileException } from 'node:child_process';
import { BatchArgumentError, commandFor } from '../processes/command.ts';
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

  /** The PATH that finds the Codex program of the session. */
  get searchPath(): string | undefined {
    return this.options.env.PATH;
  }

  async open(): Promise<OpenInbox> {
    return { send: (text) => this.send(text), close: () => {} };
  }

  private send(text: string): Promise<boolean> {
    const { program, threadId, cwd, env } = this.options;
    // With `=`, a message that starts with a dash is not read as an option.
    const args = ['queue', `--thread=${threadId}`, `--message=${text}`];
    return new Promise<void>((resolve, reject) => {
      // It throws for some errors, such as a message that is too long for a command line.
      const start = commandFor(program, args, { cwd, env });
      execFile(
        start.command,
        start.args,
        { cwd, env, timeout: QUEUE_MS, ...start.options },
        (error) => (error ? reject(error) : resolve()),
      );
    }).then(
      () => true,
      (error: ExecFileException) => {
        // The text of the error holds the command line, and so the message.
        const reason =
          error instanceof BatchArgumentError
            ? 'Use codex.exe for queued messages. The batch launcher cannot pass this argument.'
            : (error.code ?? error.signal ?? 'launch failed');
        process.stderr.write(`codex queue failed: ${reason}\n`);
        return false;
      },
    );
  }
}
