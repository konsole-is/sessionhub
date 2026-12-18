import type { CliCommand } from '@sessionhub/protocol/node';
import { sessionhubMcpServer } from '../install/claude-install.ts';
import type { AgentInstructions } from './launch-instructions.ts';

/** Claude Code adds the text of a file to the end of its system prompt. */
export class ClaudeInstructions implements AgentInstructions {
  readonly tracksTurns = true;
  readonly hookNotes = true;
  readonly labelsMessages = true;

  args(file: string): string[] {
    return ['--append-system-prompt-file', file];
  }

  /**
   * Only the user's own settings, which hold the sessionhub hooks, and only the sessionhub
   * MCP server that `sessionhub` runs. The project and local settings and `.mcp.json` of the
   * folder are not read.
   */
  untrustedCodeArgs(sessionhub: CliCommand): string[] {
    return [
      '--setting-sources',
      'user',
      '--mcp-config',
      JSON.stringify({ mcpServers: { sessionhub: sessionhubMcpServer(sessionhub) } }),
      // --mcp-config takes each word up to the next flag, so a prompt after it needs this flag.
      '--strict-mcp-config',
    ];
  }
}
