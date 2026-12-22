import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { VERSION } from '@sessionhub/protocol';
import {
  serverInstructions,
  toolDescriptions,
  toolSchemas,
  type ToolName,
} from './tool-schemas.ts';

export function mcpServer(
  call: (name: ToolName, args: unknown) => Promise<{ text: string }>,
): McpServer {
  const server = new McpServer(
    { name: 'sessionhub', version: VERSION },
    { instructions: serverInstructions },
  );

  for (const name of Object.keys(toolSchemas) as ToolName[]) {
    server.registerTool(
      name,
      { description: toolDescriptions[name], inputSchema: toolSchemas[name].shape },
      async (args: unknown) => {
        try {
          const { text } = await call(name, args);
          return { content: [{ type: 'text' as const, text }] };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: (error as Error).message }],
          };
        }
      },
    );
  }

  return server;
}
