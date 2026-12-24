/// <reference lib="dom" />
import { ipcRenderer } from 'electron';

window.addEventListener('DOMContentLoaded', () => {
  for (const [id, keep] of [
    ['back', false],
    ['keep', true],
  ] as const)
    document.getElementById(id)!.addEventListener('click', (event) => {
      if (event.isTrusted) ipcRenderer.send('sessionhub:keep-theme', keep);
    });
  const text = document.getElementById('seconds')!;
  let left = Number(text.dataset.seconds);
  setInterval(() => {
    left = Math.max(0, left - 1);
    text.textContent = left === 1 ? '1 second' : `${left} seconds`;
  }, 1000);
});
