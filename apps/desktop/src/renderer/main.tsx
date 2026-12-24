import { midnight } from '@sessionhub/protocol/themes';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connectQueries } from './api/queries.ts';
import { App } from './App.tsx';
import { Panel } from './features/panel/Panel.tsx';
import { ThemeStyles } from './features/themes/ThemeStyles.tsx';
import './styles/global.css';

// The daemon pushes a notice for each change, so data never turns stale on a timer.
const client = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: 1, refetchOnWindowFocus: false } },
});
client.setQueryDefaults(['project-discussion-draft'], { gcTime: Infinity });
connectQueries(client);

const isPanel = window.location.hash === '#panel';
// The panel window is see-through, so its page paints only the rounded panel.
if (isPanel) document.documentElement.dataset.page = 'panel';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeStyles theme={midnight} />
    <QueryClientProvider client={client}>{isPanel ? <Panel /> : <App />}</QueryClientProvider>
  </StrictMode>,
);
