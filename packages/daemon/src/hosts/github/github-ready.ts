import type { GithubReady } from '@sessionhub/protocol';
import { run } from '../../processes/command.ts';
import { unavailableReason } from './github-host.ts';

/** Whether sessionhub can read GitHub through gh now, from one request with its login. */
export async function githubReady(timeout = 15_000): Promise<GithubReady> {
  try {
    const { stdout } = await run('gh', ['api', 'user', '--jq', '.login'], { timeout });
    return { state: 'ready', detail: stdout.trim() };
  } catch (error) {
    const {
      code,
      message,
      killed,
      stderr = '',
    } = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    const reason = unavailableReason(error, stderr);
    if (reason) return { state: code === 'ENOENT' ? 'missing' : 'signed_out', detail: reason };
    return { state: 'unreachable', detail: (!killed && stderr.trim()) || message };
  }
}
