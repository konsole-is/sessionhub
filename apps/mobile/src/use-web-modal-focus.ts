import { useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Platform, type View } from 'react-native';

const owners = new WeakMap<HTMLElement, Set<HTMLElement>>();
const menuItem = '[aria-pressed]';

export function useWebModalFocus(layer: 'drawer' | 'menu' | undefined) {
  const root = useRef<ComponentRef<typeof View>>(null);
  useLayoutEffect(() => {
    if (!layer || Platform.OS !== 'web' || !(root.current instanceof HTMLElement)) return;
    const overlay = root.current;
    const prior = document.activeElement;
    const behind = new Set<HTMLElement>();
    const workspace = overlay.closest('#session-workspace') ?? document.body;
    const observer = new MutationObserver(isolate);
    function isolate() {
      for (
        let branch: HTMLElement = overlay;
        branch.parentElement && branch !== workspace;
        branch = branch.parentElement
      ) {
        observer.observe(branch.parentElement, { childList: true });
        for (const sibling of Array.from(branch.parentElement.children)) {
          if (sibling === branch || !(sibling instanceof HTMLElement)) continue;
          let layers = owners.get(sibling);
          if (!layers) {
            if (sibling.hasAttribute('inert')) continue;
            layers = new Set();
            owners.set(sibling, layers);
            sibling.setAttribute('inert', '');
          }
          layers.add(overlay);
          behind.add(sibling);
        }
      }
    }
    isolate();
    if (layer === 'drawer') {
      const close = overlay.querySelector<HTMLElement>('[aria-label^="Close "]');
      if (close && !close.closest('[inert]')) close.focus({ preventScroll: true });
    }
    const cycle = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = overlay.querySelectorAll<HTMLElement>(menuItem);
      const first = items[0];
      const last = items[items.length - 1];
      if (document.activeElement !== (event.shiftKey ? first : last)) return;
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    };
    if (layer === 'menu') overlay.addEventListener('keydown', cycle);
    return () => {
      observer.disconnect();
      overlay.removeEventListener('keydown', cycle);
      for (const element of behind) {
        const layers = owners.get(element);
        if (layers?.delete(overlay) && layers.size === 0) {
          owners.delete(element);
          element.removeAttribute('inert');
        }
      }
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
    };
  }, [layer]);
  useLayoutEffect(() => {
    if (layer !== 'menu' || Platform.OS !== 'web' || !(root.current instanceof HTMLElement)) return;
    const menu = root.current;
    if (!menu.contains(document.activeElement)) {
      menu.querySelector<HTMLElement>(menuItem)?.focus({ preventScroll: true });
    }
  });
  return root;
}
