import { fillTemplate, RpcError } from '@sessionhub/protocol';
import { spawnDetached } from './child-process.ts';

/** Opens a file at a one-based line using the owner's editor command and working directory. */
export async function launchEditor(
  template: string,
  file: string,
  line: number,
  dir: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const [command, ...args] = fillTemplate(template, { file, line: String(line), dir });
  if (!command) throw new RpcError('the editor command is empty', 'invalid');
  await spawnDetached(command, args, dir, env);
}
