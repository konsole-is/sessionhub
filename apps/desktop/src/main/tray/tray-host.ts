import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const WATCHER = 'org.kde.StatusNotifierWatcher';

/** Asks the Linux desktop. Rejects when no part of the desktop answers for tray icons. */
async function askDesktop(): Promise<string> {
  const { stdout } = await promisify(execFile)(
    'dbus-send',
    [
      '--session',
      '--print-reply',
      '--reply-timeout=1000',
      `--dest=${WATCHER}`,
      '/StatusNotifierWatcher',
      'org.freedesktop.DBus.Properties.Get',
      `string:${WATCHER}`,
      'string:IsStatusNotifierHostRegistered',
    ],
    { timeout: 2000 },
  );
  return stdout;
}

/**
 * Whether the desktop shows tray icons now. Many Linux desktops do not, and Electron does not
 * say so. No answer means no tray.
 */
export async function hasTray(platform: NodeJS.Platform, ask = askDesktop): Promise<boolean> {
  if (platform !== 'linux') return true;
  try {
    return /\bboolean true\b/.test(await ask());
  } catch {
    return false;
  }
}
