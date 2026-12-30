import type { ServerRestart } from '@sessionhub/protocol';

export const codeOf = (failure: unknown) =>
  failure instanceof Error && 'code' in failure ? failure.code : undefined;

/** The server restart that the failure asks the owner to agree to, or null for any other failure. */
export function restartFor(
  failure: unknown,
): { label: string; restartServer: ServerRestart } | null {
  const code = codeOf(failure);
  if (code === 'gemini_server_version') return { label: 'Restart server', restartServer: 'idle' };
  if (code === 'gemini_server_busy') return { label: 'Restart anyway', restartServer: 'force' };
  return null;
}
