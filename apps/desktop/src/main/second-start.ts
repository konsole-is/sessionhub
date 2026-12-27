import { VERSION } from '@sessionhub/protocol';

/** What a copy of the app tells the one that runs already. */
type Copy = { version: string; execPath: string; args: string[] };

export const thisCopy = (): Copy => ({
  version: VERSION,
  execPath: process.execPath,
  args: process.argv.slice(1),
});

/**
 * The program to start in place of this app, or null to show this app. An app that is hidden in
 * the tray can be older than the one that the owner opens now, which can be in another folder.
 */
export function replacement(
  started: unknown,
  hidden: boolean,
): Pick<Copy, 'execPath' | 'args'> | null {
  const { version, execPath, args } = (started ?? {}) as Partial<Copy>;
  if (!hidden || !version || !execPath || version === VERSION) return null;
  return { execPath, args: args ?? [] };
}
