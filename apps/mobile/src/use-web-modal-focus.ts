import { useLayoutEffect, useRef, type ComponentRef } from 'react';
import { Platform, type View } from 'react-native';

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
          if (
            sibling === branch ||
            !(sibling instanceof HTMLElement) ||
            sibling.hasAttribute('inert')
          )
            continue;
          sibling.setAttribute('inert', '');
          behind.add(sibling);
        }
      }
    }
    isolate();
    const menuItems = () => overlay.querySelectorAll<HTMLElement>('[aria-pressed]');
    const initial =
      layer === 'menu'
        ? menuItems()[0]
        : overlay.querySelector<HTMLElement>('[aria-label^="Close "]');
    initial?.focus({ preventScroll: true });
    const cycle = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = menuItems();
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
      for (const element of behind) element.removeAttribute('inert');
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
    };
  }, [layer]);
  return root;
}
