import type { CliCommand } from '@sessionhub/protocol/node';
import { shellQuote } from '@sessionhub/protocol/node';
import { programName } from './launch-instructions.ts';

/**
 * The command-line words that let the agent that `command` starts report to sessionhub,
 * for an agent whose own settings do not hold the hooks of sessionhub. `sessionhub` is the
 * command that runs sessionhub.
 */
export function hookArgs(command: string, sessionhub: CliCommand): string[] {
  if (programName(command) !== 'codex') return [];
  const hook = [sessionhub.command, ...sessionhub.args, 'hook', 'codex', 'SessionStart']
    .map(shellQuote)
    .join(' ');
  // Codex stores the owner's trust with a hash of this definition. One that differs between
  // sessions would ask the owner again each time.
  const definition = `{type="command",command=${JSON.stringify(hook)},timeout=5}`;
  return ['-c', `hooks.SessionStart=[{hooks=[${definition}]}]`];
}
