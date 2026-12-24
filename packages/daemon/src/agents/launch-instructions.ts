import { basename } from 'node:path';
import { claudeCommand } from '@sessionhub/protocol';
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

/** The name of the program that a command line runs: the file name of its first word, without `.exe`. */
export function programName(command: string): string {
  const first = /^\s*("[^"]*"|'[^']*'|\S+)(?=\s|$)/.exec(command)?.[1] ?? '';
  return basename(first.replaceAll(/^["']|["']$/g, '')).replace(/\.(exe|cmd)$/i, '');
}

/** How the agent that `command` starts takes instructions, or null when it takes none. */
export function instructionsFor(command: string, shell = 'bash'): AgentInstructions | null {
  const name = claudeCommand(command, shell).matches ? 'claude' : programName(command);
  return BY_PROGRAM.get(name) ?? null;
}

/**
 * Whether a word of a shell command is `claude` or a full path to it. Quotes around the whole
 * word can hold a path with spaces. A relative path can lead into the folder of the session,
 * and a path with a drive is relative outside Windows.
 */
export function isDirectClaude(word: string, platform = process.platform): boolean {
  const windows = platform === 'win32';
  const quoted = /^(["'])(.*)\1$/.exec(word)?.[2];
  if (quoted !== undefined) {
    // A shell acts on these characters in double quotes, and a quote ends the word early.
    if (/["'$`!]/.test(quoted)) return false;
    return windows
      ? /^(([a-z]:)?[\\/](.*[\\/])?)?claude(\.exe|\.cmd)?$/i.test(quoted)
      : /^(\/(.*\/)?)?claude$/.test(quoted);
  }
  return windows
    ? /^([a-z]:\/[\w@%+=:,./-]*|\/[\w@%+=:,./-]*)?claude(\.exe|\.cmd)?$/i.test(word)
    : /^(\/[\w@%+=:,./-]*)?claude$/.test(word);
}
