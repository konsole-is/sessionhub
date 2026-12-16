import type { AgentInstructions } from './launch-instructions.ts';

/** Claude Code adds the text of a file to the end of its system prompt. */
export class ClaudeInstructions implements AgentInstructions {
  args(file: string): string[] {
    return ['--append-system-prompt-file', file];
  }
}
