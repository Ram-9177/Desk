// Mounting a React screen set inside ONE Desk's page: one call per module (web/<name>/main.tsx). The screens' own
// address (#/c/<name>/<path>) stays in the browser's address bar; ONE Desk keeps its sign-in, menu and campus picker.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { HostContext, type Host } from './host.tsx';

export function mountApp(el: HTMLElement, host: Host, base: string, routes: RouteObject[], opts: { push?: boolean } = {}) {
  const here = () => {
    const h = location.hash.startsWith(base) ? location.hash.slice(base.length) : '';
    return h.startsWith('/') ? h : '/';
  };
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: 10000, retry: (n, e: any) => n < 2 && !(e?.status >= 400 && e?.status < 500), refetchOnWindowFocus: true } },
  });
  const router = createMemoryRouter(routes, { initialEntries: [here()] });
  const stop = router.subscribe(s => {
    const h = base + (s.location.pathname === '/' ? '' : s.location.pathname) + s.location.search;
    if (location.hash !== h) history[opts.push ? 'pushState' : 'replaceState'](null, '', h);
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
