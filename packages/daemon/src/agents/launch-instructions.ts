import { basename } from 'node:path';
import type { CliCommand } from '@sessionhub/protocol/node';
import { ClaudeInstructions } from './claude-instructions.ts';

/**
 * How an agent takes instructions for its system prompt when it starts. The daemon writes the
 * instructions to a file, and puts the words that `args` gives into the start or resume command.
 */
export interface AgentInstructions {
  /** The command-line words that hand the instructions in `file` to the agent. */
  args(file: string): string[];
  /** The agent reports the start and end of each turn, so sessionhub knows when it waits. */
  readonly tracksTurns: boolean;
  /** The agent's hooks can hand it a note while it works, without typed input. */
  readonly hookNotes: boolean;
  /**
   * The agent shows a message that reaches its inbox as one of another session, so it needs
   * the rule of `messageRule` to know the real sender.
   */
  readonly labelsMessages: boolean;
  /**
   * The command-line words that keep the agent from running a command that the files of
   * the folder configure, such as a hook or an MCP server, for a folder of untrusted code.
   * `sessionhub` is the command that runs sessionhub, for its own MCP server.
   */
  untrustedCodeArgs(sessionhub: CliCommand): string[];
}

/** The agents that take instructions, by the name of their program. */
const BY_PROGRAM: ReadonlyMap<string, AgentInstructions> = new Map([
  ['claude', new ClaudeInstructions()],
]);

/** The program that a command line runs: its first word, without quotes. */
export function programOf(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? '';
  return first.replaceAll(/^["']|["']$/g, '');
}

/** The name of the program that a command line runs: the file name of its first word. */
export function programName(command: string): string {
  return basename(programOf(command));
}

/** How the agent that `command` starts takes instructions, or null when it takes none. */
export function instructionsFor(command: string): AgentInstructions | null {
  return BY_PROGRAM.get(programName(command)) ?? null;
}
