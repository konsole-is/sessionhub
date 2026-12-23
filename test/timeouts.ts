const windows = process.platform === 'win32';

/**
 * The time limits of a test and of a hook, for the configuration of each Vitest project.
 * Windows starts a program many times slower, and one test can run ten git commands. A runner
 * of GitHub with Windows can also stand almost still for 40 seconds.
 */
export const timeouts = windows ? { testTimeout: 90_000, hookTimeout: 90_000 } : {};

/** The options of a group of tests that each run many git commands. */
export const manyGitCommands = { timeout: windows ? 90_000 : 30_000 };

/** How long a test waits for something that another program does, such as a shell or a git hook. */
export const waitTimeout = windows ? 30_000 : 8000;

/** On Windows CI, a single installed Codex hook can take over ten seconds in PowerShell. */
export const codexHookTimeout = Math.max(10_000, waitTimeout);
