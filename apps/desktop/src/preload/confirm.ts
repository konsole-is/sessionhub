/// <reference lib="dom" />
import { ipcRenderer } from 'electron';

function answer(save: boolean) {
  ipcRenderer.send('sessionhub:confirm-commands', save);
}

window.addEventListener('DOMContentLoaded', () => {
  document.getElementById('cancel')!.addEventListener('click', () => answer(false));
  document.getElementById('save')!.addEventListener('click', (event) => {
    if (event.isTrusted) answer(true);
  });
  window.addEventListener('keyup', (event) => {
    if (event.key === 'Escape') answer(false);
  });
});
