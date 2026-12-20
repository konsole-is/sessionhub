import { codexArguments } from '@sessionhub/protocol';

/** Keep Codex's screen mode so it can collapse tool calls and scroll its own transcript. */
export function codexLaunchArgs(command: string, shell = 'bash'): string[] {
  const existing = codexArguments(command, shell);
  if (!existing) return [];
  // Hooks on the shared server inherit the environment of whichever session started it.
  // Codex refuses --no-daemon twice or alongside --remote.
  if (existing.some((word) => /^--(?:no-daemon|remote)(?:=|$)/.test(word))) return [];
  return ['--no-daemon'];
}
