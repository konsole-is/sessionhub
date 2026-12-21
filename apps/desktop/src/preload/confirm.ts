/// <reference lib="dom" />
import { ipcRenderer } from 'electron';

function answer(save: boolean) {
  ipcRenderer.send('sessionhub:confirm-commands', save);
}

window.addEventListener('DOMContentLoaded', () => {
  const cancel = document.getElementById('cancel')!;
  const save = document.getElementById('save')!;
  cancel.addEventListener('click', () => answer(false));
  save.addEventListener('click', (event) => {
    if (event.isTrusted) answer(true);
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (
      !event.isTrusted ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.target !== cancel && event.target !== save) return;
    event.preventDefault();
    (event.target === cancel ? save : cancel).focus();
  });
  window.addEventListener('keyup', (event) => {
    if (event.key === 'Escape') answer(false);
  });
});
