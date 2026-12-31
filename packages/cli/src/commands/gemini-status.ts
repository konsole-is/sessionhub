import { spawn } from 'node:child_process';
import { connectToDaemon, resolvePaths } from '@sessionhub/protocol/node';
import { ownerStatusLine } from '@sessionhub/daemon/gemini-status';
import { readStdin } from './hook.ts';

async function report(raw: string, launchId: string, sessionId: string) {
  let data;
  try {
    data = JSON.parse(raw) ?? {};
  } catch {
    data = {};
  }
  const {
    tool_confirmation_pending: toolConfirmationPending = false,
    task_count: taskCount = 0,
    subagents,
  } = data;
  const client = await connectToDaemon(resolvePaths(), 300, { timeoutMs: 500 });
  try {
    await client.request('gemini.status', {
      sessionId,
      launchId,
      conversationId: data.conversation_id ?? '',
      transcriptPath: data.transcript_path ?? null,
      agentState: data.agent_state ?? '',
      toolConfirmationPending,
      taskCount,
      subagents: Array.isArray(subagents)
        ? subagents.map((agent) => ({ status: agent?.status }))
        : subagents,
      searchPath: process.env.PATH ?? '',
    });
  } finally {
    client.destroy();
  }
}

/** A missing daemon must not silence the owner's status line. */
export async function geminiStatusCommand(launchId?: string): Promise<number> {
  const raw = (await readStdin()) ?? '';
  const sessionId = process.env.SESSIONHUB_SESSION;
  const sent = sessionId && launchId ? report(raw, launchId, sessionId).catch(() => {}) : undefined;
  const line = ownerStatusLine();
  if (line) {
    const child = spawn(line.command, { shell: true, stdio: ['pipe', 'inherit', 'inherit'] });
    child.stdin.on('error', () => {});
    child.on('error', () => {});
    child.stdin.end(raw);
  }
  await sent;
  return 0;
}
