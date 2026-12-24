import type { PageAddress } from '../shared/page-address.ts';
import { App } from './App.tsx';
import { Panel } from './features/panel/Panel.tsx';
import { settingsTabs } from './features/settings/tabs.ts';
import { setAddress } from './load-page.ts';
// After the app, so that its global styles stay the last ones.
import { renderPage } from './render-page.tsx';

/** Shows the app, or the floating panel, on the live daemon. */
export function startApp(address: Exclude<PageAddress, { page: 'tour' }>): void {
  if (address.page === 'panel') {
    // The panel window is see-through, so its page paints only the rounded panel.
    document.documentElement.dataset.page = 'panel';
    renderPage(<Panel />);
    return;
  }
  const { session, settings } = address;
  const tab = settingsTabs.find(({ id }) => id === settings)?.id;
  // A reload later shows what the owner had open last, not this place again.
  setAddress({ page: 'main' });
  renderPage(<App openAt={{ ...(session && { session }), ...(tab && { settings: tab }) }} />);
}
