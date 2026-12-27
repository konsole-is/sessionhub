import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { TestDaemon } from '../../../test/e2e/harness.ts';

const desktop = fileURLToPath(new URL('..', import.meta.url));
/** The Electron binary of the workspace: the `electron` package exports its path. */
const electronBinary = createRequire(import.meta.url)('electron') as unknown as string;

/** The app that `launchApp` started, with its main window. */
export interface TestApp {
  app: ElectronApplication;
  window: Page;
  /** Closes the app. With `tracePath`, it first saves the Playwright trace of the run there. */
  close(tracePath?: string): Promise<void>;
  /** Starts the app a second time, as a click on its launcher does. That process ends itself. */
  startAgain(): Promise<void>;
}

/**
 * Starts the built app (`make build`) against the test daemon. It gets the environment of the
 * daemon, so it connects to that socket and never to the user's own daemon, and a profile
 * folder of its own, so its single-instance lock never hands over to an app that the user has
 * open.
 */
export async function launchApp(daemon: TestDaemon, savedProfile?: string): Promise<TestApp> {
  const profile = savedProfile ?? mkdtempSync(join(daemon.home, 'profile-'));
  const env: Record<string, string> = { ...daemon.env };
  const args = [join(desktop, 'out/main/index.js'), `--user-data-dir=${profile}`];
  // WAYLAND_DISPLAY stays out, so that the app does not start itself again under XWayland.
  // Without a display, as on a machine with no xvfb-run, the window draws off screen.
  // xvfb-run hands its X authorization cookie over in XAUTHORITY.
  if (process.env.DISPLAY) {
    env.DISPLAY = process.env.DISPLAY;
    if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY;
  } else if (process.platform === 'linux')
    args.push('--ozone-platform=headless', '--ozone-override-screen-size=1920,1080');
  // The app must not put an icon into the tray of the user who runs the tests.
  if (process.platform === 'linux') env.DBUS_SESSION_BUS_ADDRESS = 'disabled:';
  const removeProfile = () =>
    !savedProfile &&
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  let app: ElectronApplication;
  try {
    app = await electron.launch({ executablePath: electronBinary, args, cwd: desktop, env });
  } catch (error) {
    removeProfile();
    throw error;
  }
  let window: Page;
  try {
    await app.context().tracing.start({ screenshots: true, snapshots: true });
    window = await app.firstWindow();
  } catch (error) {
    await app.close().catch(() => {});
    removeProfile();
    throw error;
  }
  return {
    app,
    window,
    async startAgain() {
      await once(spawn(electronBinary, args, { cwd: desktop, env, stdio: 'ignore' }), 'exit');
    },
    async close(tracePath) {
      try {
        await app.context().tracing.stop(tracePath ? { path: tracePath } : {});
      } finally {
        await app.close();
        removeProfile();
      }
    },
  };
}
