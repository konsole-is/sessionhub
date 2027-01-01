import { join } from 'node:path';
import type { GeminiStatus } from '@sessionhub/protocol';
import type { CliCommand } from '@sessionhub/protocol/node';
import { readRegularFile } from '../fs/regular-file.ts';
import { geminiCommand, geminiHome } from './gemini-command.ts';

export function geminiStatusReport(raw: string, searchPath: string): GeminiStatus {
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
  return {
    conversationId: data.conversation_id ?? '',
    transcriptPath: data.transcript_path ?? null,
    agentState: data.agent_state ?? '',
    toolConfirmationPending,
    taskCount,
    subagents: Array.isArray(subagents)
      ? subagents.map((agent) => ({ status: agent?.status }))
      : subagents,
    searchPath,
  };
}

export function ownerStatusLine(env = process.env, platform = process.platform) {
  const home = geminiHome(env, platform);
  try {
    const file = readRegularFile(
      join(home, '.gemini', 'antigravity-cli', 'settings.json'),
      4 * 1024 * 1024,
      { followSymlinks: true },
    );
    if (!file || file.truncated) return;
    const line = JSON.parse(file.bytes.toString('utf8'))?.statusLine;
    if (line?.enabled === false || typeof line?.command !== 'string' || !line.command.trim())
      return;
    return { command: line.command as string, stack: line.stack_with_default === true };
  } catch {
    return;
  }
}

/** Only the visible terminal gets this override. Keep the owner's command out of shell history. */
export function geminiSettings(
  cli: CliCommand,
  launchId: string,
  env = process.env,
  platform = process.platform,
) {
  const command = geminiCommand(
    { ...cli, args: [...cli.args, 'gemini-status', launchId] },
    platform,
  );
  return JSON.stringify({
    statusLine: {
      type: 'command',
      enabled: true,
      command,
      stack_with_default: ownerStatusLine(env, platform)?.stack ?? true,
    },
  });
}
