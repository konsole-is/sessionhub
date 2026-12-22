import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { mcpServer } from '@sessionhub/daemon/mcp-server';
import { ensureDaemon } from '../daemon-control.ts';

/** The stdio server finds the calling session by environment or parent process. */
export async function mcpCommand(): Promise<number> {
  const caller = { sessionEnv: process.env.SESSIONHUB_SESSION ?? null, parentPid: process.ppid };
  const server = mcpServer(async (tool, args) => {
    const client = await ensureDaemon(undefined, undefined, { timeoutMs: 120_000 });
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
