import { join } from 'node:path';
import type { ThemeProposal } from '@sessionhub/protocol';
import { BrowserWindow } from 'electron';
import { escapeHtml } from './escape-html.ts';
import type { TrialWindow } from './theme-trial.ts';
import { onScreen, workArea, zoomedSize } from './zoom.ts';

const size = { width: 440, height: 164 };

/** The page has fixed colors, so that it stays readable whatever the look does to the app. */
const page = ({ session, updates, seconds }: ThemeProposal) => `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>sessionhub · Keep this look?</title>
<style>
  * { box-sizing:border-box }
  body { margin:0; height:100vh; display:flex; flex-direction:column; background:#151518;
    color:#ededf0; font:14px/1.45 system-ui,sans-serif; color-scheme:dark; border:1px solid #44444b }
  main { flex:1; padding:14px 18px 0; min-height:0 }
  h1 { margin:0 0 4px; font-size:16px }
  h1, p { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  p { margin:0; color:#c4c4cb }
  footer { display:flex; justify-content:flex-end; gap:10px; padding:10px 18px 14px }
  button { padding:6px 16px; border:1px solid #44444b; border-radius:6px; cursor:pointer;
    background:#1a1a1d; color:#ededf0; font:inherit }
  button:last-child { background:#202839; color:#8fb4ff; border-color:#384860 }
  button:hover { filter:brightness(1.2) }
  button:focus-visible { outline:2px solid #8fb4ff; outline-offset:2px }
  .time { height:3px; background:#8fb4ff; transform-origin:left; animation:run ${seconds}s linear forwards }
  @keyframes run { to { transform:scaleX(0) } }
</style>
<main>
  <h1>${updates ? `Update “${escapeHtml(updates)}”?` : 'Keep this look?'}</h1>
  <p>From the session “${escapeHtml(session)}”</p>
  <p>The old look returns in <span id="seconds" data-seconds="${seconds}">${seconds} seconds</span>.</p>
</main>
<footer>
  <button id="back">Change back</button>
  <button id="keep">Keep</button>
</footer>
<div class="time"></div></html>`;

/**
 * Opens the window that asks the owner to keep a look. It takes no keyboard focus, so a key that
 * the owner types into a terminal cannot answer it.
 */
export function openThemeWindow(parent: BrowserWindow, proposal: ThemeProposal): TrialWindow {
  const around = parent.getBounds();
  const zoomFactor = parent.webContents.getZoomFactor();
  const area = workArea(parent);
  const { width, height } = zoomedSize(size, zoomFactor, area);
  const window = new BrowserWindow({
    parent,
    show: false,
    frame: false,
    ...onScreen(
      {
        x: Math.round(around.x + (around.width - width) / 2),
        y: Math.round(around.y + 56),
        width,
        height,
      },
      area,
    ),
    minWidth: width,
    minHeight: height,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: '#151518',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      zoomFactor,
      preload: join(import.meta.dirname, '../preload/theme.cjs'),
    },
  });
  const contents = window.webContents;
  let keep = false;
  const kept = new Promise<boolean>((resolve) => window.once('closed', () => resolve(keep)));
  const close = () => {
    if (!window.isDestroyed()) window.destroy();
  };
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.ipc.once('sessionhub:keep-theme', (event, answer) => {
    keep = event.senderFrame === contents.mainFrame && answer === true;
    close();
  });
  contents.once('render-process-gone', close);
  const shown = window
    .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(proposal)))
    .then(
      () => {
        if (window.isDestroyed()) return false;
        window.showInactive();
        return true;
      },
      () => false,
    );
  return { shown, kept, close };
}
