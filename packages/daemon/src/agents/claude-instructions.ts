import { homedir } from 'node:os';
import { join } from 'node:path';
import { registeredServer } from '../install/claude-install.ts';
import type { AgentInstructions } from './launch-instructions.ts';
import { envValue } from './trust-files.ts';

/** Claude Code adds the text of a file to the end of its system prompt. */
export class ClaudeInstructions implements AgentInstructions {
  readonly tracksTurns = true;
  readonly hookNotes = true;

  args(file: string): string[] {
    return ['--append-system-prompt-file', file];
  }

  /**
   * Only the user's own settings, which hold the sessionhub hooks, and only the sessionhub
   * MCP server. The project and local settings and `.mcp.json` of the folder are not read.
   */
  untrustedCodeArgs(): string[] {
    const server = registeredServer(envValue('CLAUDE_CONFIG_DIR') ?? join(homedir(), '.claude'));
    const args = ['--setting-sources', 'user', '--strict-mcp-config'];
    return server
      ? [...args, '--mcp-config', JSON.stringify({ mcpServers: { sessionhub: server } })]
      : args;
  }
}
