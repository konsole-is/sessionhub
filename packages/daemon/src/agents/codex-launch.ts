import { codexCommand } from '@sessionhub/protocol';

/** Extra flags for session hooks and terminal scrollback when starting or resuming Codex. */
export function codexLaunchArgs(command: string): string[] {
  if (!codexCommand(command).matches) return [];
  const args: string[] = [];
  // Hooks on the shared server inherit the environment of whichever session started it.
  // Codex refuses --no-daemon twice or alongside --remote.
  if (!/\s--(?:no-daemon|remote)(?=[\s=]|$)/.test(command)) args.push('--no-daemon');
  if (!/\s--no-alt-screen(?=\s|$)/.test(command)) args.push('--no-alt-screen');
  return args;
}
