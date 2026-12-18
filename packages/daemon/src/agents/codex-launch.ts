import { codexCommand } from '@sessionhub/protocol';

/** The words that `command` needs so that the hooks of Codex can tell which session they run in. */
export function codexLaunchArgs(command: string): string[] {
  if (!codexCommand(command).matches) return [];
  // Codex refuses the flag twice, and next to --remote.
  if (/\s--(?:no-daemon|remote)(?=[\s=]|$)/.test(command)) return [];
  // Hooks get the environment of the process that runs them. On the shared server of Codex,
  // that is the environment of whichever session started the server.
  return ['--no-daemon'];
}
