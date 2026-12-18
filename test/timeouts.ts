/**
 * The time limits of a test and of a hook, for the configuration of each Vitest project.
 * Windows starts a program many times slower, and one test can run ten git commands.
 */
export const timeouts =
  process.platform === 'win32' ? { testTimeout: 30_000, hookTimeout: 30_000 } : {};
