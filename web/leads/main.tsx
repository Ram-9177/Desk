// The entry the build makes (public/apps/leads-app.js). ONE Desk's page for #/c/leads calls mount() with the element to
// draw in and its helpers; mount() returns the function that takes the screens down again. The tab (#/c/leads/all …)
// is kept in the address bar: a new tab adds a history entry without ONE Desk redrawing the page.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from './App.tsx';
import { HostContext, type Host } from '../shared/host.tsx';

const BASE = '#/c/leads';
const here = () => {
  const h = location.hash.startsWith(BASE) ? location.hash.slice(BASE.length) : '';
  return h.startsWith('/') ? h : '/';
};
export function mount(el: HTMLElement, host: Host) {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: 10000, retry: (n, e: any) => n < 2 && !(e?.status >= 400 && e?.status < 500), refetchOnWindowFocus: true } },
  });
  const router = createMemoryRouter(routes, { initialEntries: [here()] });
  const stop = router.subscribe(s => {
    const h = BASE + (s.location.pathname === '/' ? '' : s.location.pathname);
    if (location.hash !== h) history.replaceState(null, '', h);
  });
  const root = createRoot(el);
  root.render(
    <StrictMode>
      <HostContext.Provider value={host}>
        <QueryClientProvider client={qc}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </HostContext.Provider>
    </StrictMode>,
  );
  return () => {
    stop();
    root.unmount();
    qc.clear();
  };
}
