import { codexArguments } from '@sessionhub/protocol';

/** Extra flags for session hooks and terminal scrollback when starting or resuming Codex. */
export function codexLaunchArgs(command: string, shell = 'bash'): string[] {
  const existing = codexArguments(command, shell);
  if (!existing) return [];
  const args: string[] = [];
  // Hooks on the shared server inherit the environment of whichever session started it.
  // Codex refuses --no-daemon twice or alongside --remote.
  if (!existing.some((word) => /^--(?:no-daemon|remote)(?:=|$)/.test(word)))
    args.push('--no-daemon');
  if (!existing.includes('--no-alt-screen')) args.push('--no-alt-screen');
  return args;
}
