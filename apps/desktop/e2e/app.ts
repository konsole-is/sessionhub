import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type Page } from '@playwright/test';
import type { TestDaemon } from '../../../test/e2e/harness.ts';

const desktop = fileURLToPath(new URL('..', import.meta.url));
/** The Electron binary of the workspace: the `electron` package exports its path. */
const electronBinary = createRequire(import.meta.url)('electron') as unknown as string;

/** The app that `launchApp` started, with its main window. */
export interface TestApp {
  window: Page;
  /** Closes the app. With `tracePath`, it first saves the Playwright trace of the run there. */
  close(tracePath?: string): Promise<void>;
}

/**
 * Starts the built app (`make build`) against the test daemon. It gets the environment of the
 * daemon, so it connects to that socket and never to the user's own daemon, and a profile
 * folder of its own, so its single-instance lock never hands over to an app that the user has
 * open.
 */
export async function launchApp(daemon: TestDaemon): Promise<TestApp> {
  const profile = mkdtempSync(join(daemon.home, 'profile-'));
  const env: Record<string, string> = { ...daemon.env };
  const args = [join(desktop, 'out/main/index.js'), `--user-data-dir=${profile}`];
  // WAYLAND_DISPLAY stays out, so that the app does not start itself again under XWayland.
  // Without a display, as on a machine with no xvfb-run, the window draws off screen.
  if (process.env.DISPLAY) env.DISPLAY = process.env.DISPLAY;
  else if (process.platform === 'linux') args.push('--ozone-platform=headless');
  const app = await electron.launch({ executablePath: electronBinary, args, cwd: desktop, env });
  await app.context().tracing.start({ screenshots: true, snapshots: true });
  const window = await app.firstWindow();
  return {
    window,
    async close(tracePath) {
      await app.context().tracing.stop(tracePath ? { path: tracePath } : {});
      await app.close();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
