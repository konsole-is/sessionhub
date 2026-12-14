import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  serverInstructions,
  toolDescriptions,
  toolSchemas,
  type ToolName,
} from '@sessionhub/daemon/tool-schemas';
import { VERSION } from '@sessionhub/protocol';
import { ensureDaemon } from '../daemon-control.ts';

/**
 * The MCP server that an agent starts. It lists sessionhub's tools and forwards every
 * call to the daemon, with what the daemon needs to find the calling session.
 */
export async function mcpCommand(): Promise<number> {
  const server = new McpServer(
    { name: 'sessionhub', version: VERSION },
    { instructions: serverInstructions },
  );
  const caller = { sessionEnv: process.env.SESSIONHUB_SESSION ?? null, parentPid: process.ppid };

  for (const name of Object.keys(toolSchemas) as ToolName[]) {
    server.registerTool(
      name,
      { description: toolDescriptions[name], inputSchema: toolSchemas[name].shape },
      async (args: unknown) => {
        try {
          const client = await ensureDaemon(undefined, undefined, { timeoutMs: 120_000 });
          try {
            const { text } = await client.request('mcp.call', { caller, tool: name, args });
            return { content: [{ type: 'text' as const, text }] };
          } finally {
            client.close();
          }
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: (error as Error).message }],
          };
        }
      },
    );
  }

  await server.connect(new StdioServerTransport());
  await new Promise<void>((resolve) => process.stdin.once('close', resolve));
  return 0;
}
