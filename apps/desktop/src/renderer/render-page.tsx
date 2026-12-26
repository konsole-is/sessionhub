import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { connectQueries } from './api/queries.ts';
import { AppTheme } from './features/themes/AppTheme.tsx';
import { ZoomKeys } from './features/zoom/ZoomKeys.tsx';
import './styles/global.css';

/** Renders `page` in the window, with the queries that the notifications of `bridge()` refresh. */
export function renderPage(page: ReactNode): void {
  // The daemon pushes a notice for each change, so data never turns stale on a timer.
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: 1, refetchOnWindowFocus: false } },
  });
  client.setQueryDefaults(['project-discussion-draft'], { gcTime: Infinity });
  connectQueries(client);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <AppTheme />
        <ZoomKeys />
        {page}
      </QueryClientProvider>
    </StrictMode>,
  );
}
