import type { ExecFileException } from 'node:child_process';
import { BatchArgumentError, run } from '../processes/command.ts';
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
    return run(program, args, { cwd, env, timeout: QUEUE_MS, killSignal: 'SIGKILL' }).then(
      () => true,
      (error: ExecFileException) => {
        // The text of the error holds the command line, and so the message.
        if (error.killed || error.signal || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          throw new Error('codex queue delivery is uncertain');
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
