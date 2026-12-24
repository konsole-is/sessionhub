import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { mcpServer } from '@sessionhub/daemon/mcp-server';
import type { McpCaller } from '@sessionhub/protocol';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { ensureDaemon } from '../daemon-control.ts';

function geminiCaller(meta?: Record<string, unknown>): McpCaller {
  const rootConversationId = meta?.['antigravity.google/root_conversation_id'];
  const conversationId = meta?.['antigravity.google/conversation_id'];
  if (
    typeof rootConversationId !== 'string' ||
    !rootConversationId ||
    conversationId !== rootConversationId
  )
    throw new Error('Sessionhub needs a top-level Gemini conversation ID for this call.');
  return { sessionEnv: null, parentPid: 0, gemini: { rootConversationId, conversationId } };
}

export async function mcpCommand(agent?: string): Promise<number> {
  const server = mcpServer(async (tool, args, meta) => {
    const caller: McpCaller =
      agent === 'gemini'
        ? geminiCaller(meta)
        : { sessionEnv: process.env.SESSIONHUB_SESSION ?? null, parentPid: process.ppid };
    const options = { timeoutMs: 120_000 };
    const client = caller.gemini
      ? await connectToDaemon(resolvePaths(), 1000, options)
      : await ensureDaemon(undefined, undefined, options);
    try {
      return await client.request('mcp.call', { caller, tool, args });
    } finally {
      client.close();
    }
  });
  await server.connect(new StdioServerTransport());
  await new Promise<void>((resolve) => process.stdin.once('close', resolve));
  return 0;
}
