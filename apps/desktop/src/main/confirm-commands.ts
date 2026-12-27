import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import { escapeHtml } from './escape-html.ts';
import type { CommandChange } from './save-config.ts';
import { workArea, zoomedSize } from './zoom.ts';

const text = (value: string | null) => escapeHtml(value ?? '(none)');

function confirmationPage(changes: CommandChange[]) {
  const title =
    changes.length === 1 ? 'Save a changed command?' : `Save ${changes.length} changed commands?`;
  const rows = changes
    .map(
      ({ label, before, after }) => `
    <section>
      <h2>${text(label)}</h2>
      <div>Current</div><pre>${text(before)}</pre>
      <div>New</div><pre class="new">${text(after)}</pre>
    </section>`,
    )
    .join('');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>sessionhub · Confirm commands</title>
<style>
  body { margin:0; height:100vh; display:flex; flex-direction:column; background:#151518;
    color:#ededf0; font:14px/1.5 system-ui,sans-serif; color-scheme:dark }
  header, main, footer { padding:16px 22px }
  header { padding-bottom:0; color:#c4c4cb }
  h1 { margin:0 0 4px; color:#ededf0; font-size:19px }
  main { overflow:auto; flex:1 }
  h2 { font-size:14px; margin:0 0 10px; overflow-wrap:anywhere }
  section + section { border-top:1px solid #34343b; padding-top:16px }
  div { font-size:12px; color:#a0a0a8 }
  pre { margin:4px 0 12px; background:#0e0e10; padding:9px 12px; border-radius:6px;
    white-space:pre-wrap; overflow-wrap:anywhere; font:13px/1.5 monospace }
  .new { color:#b8cfff; background:#202839 }
  footer { display:flex; align-items:center; justify-content:flex-end; gap:12px;
    background:#121215; border-top:1px solid #2a2a2f }
  footer span { margin-right:auto; font-size:12px; color:#a0a0a8 }
  @media (max-width:400px) { footer span { display:none } }
  button { min-width:84px; padding:6px 18px; border:1px solid #44444b; border-radius:6px; cursor:pointer;
    background:#1a1a1d; color:#ededf0; font:inherit }
  button:last-child { background:#202839; color:#8fb4ff; border-color:#384860 }
  button:hover { filter:brightness(1.2) }
  button:focus-visible { outline:2px solid #8fb4ff; outline-offset:3px }
</style>
<header><h1>${title}</h1>Sessionhub runs these commands as programs. Only save commands you trust.</header>
<main tabindex="0">${rows}</main>
<footer>
  <span>← → Choose &nbsp; ↵ Select</span>
  <button id="cancel" autofocus>Cancel</button>
  <button id="save">Save</button>
</footer></html>`;
}

export async function confirmCommands(
  parent: BrowserWindow | null,
  changes: CommandChange[],
): Promise<boolean> {
  if (!parent || parent.isDestroyed()) return false;
  const zoomFactor = parent.webContents.getZoomFactor();
  const area = workArea(parent);
  const min = zoomedSize({ width: 360, height: 300 }, zoomFactor, area);
  const dialog = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    ...zoomedSize({ width: 580, height: 430 }, zoomFactor, area),
    minWidth: min.width,
    minHeight: min.height,
    backgroundColor: '#151518',
    autoHideMenuBar: true,
    fullscreenable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      zoomFactor,
      preload: join(import.meta.dirname, '../preload/confirm.cjs'),
    },
  });
  const page = dialog.webContents;
  let approved = false;
  const closed = new Promise<boolean>((resolve) => dialog.once('closed', () => resolve(approved)));
  page.setWindowOpenHandler(() => ({ action: 'deny' }));
  page.on('will-navigate', (event) => event.preventDefault());
  page.ipc.once('sessionhub:confirm-commands', (event, save) => {
    approved = event.senderFrame === page.mainFrame && save === true;
    dialog.destroy();
  });
  page.once('render-process-gone', () => dialog.destroy());
  try {
    await dialog.loadURL(
      'data:text/html;charset=utf-8,' + encodeURIComponent(confirmationPage(changes)),
    );
    if (!dialog.isDestroyed()) dialog.show();
  } catch {
    if (!dialog.isDestroyed()) dialog.destroy();
  }
  return closed;
}
