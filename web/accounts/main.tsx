// The entry the build makes (public/accounts-app/accounts-app.js). ONE Desk's page for #/c/accounts calls mount() with
// the element to draw in and its helpers; mount() returns the function that takes the screens down again.
// The in-app address (#/c/accounts/vendors/…) is kept in the browser's address bar: a new tab adds a history entry
// without ONE Desk redrawing the page, and Back (or a bookmark) opens ONE Desk's page again on that tab.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { routes } from './App.tsx';
import { HostContext, type Host } from './host.tsx';
import './styles.css';

const BASE = '#/c/accounts';
const here = () => {
  const h = location.hash.startsWith(BASE) ? location.hash.slice(BASE.length) : '';
  return h.startsWith('/') ? h : '/vouchers';
};
export function mount(el: HTMLElement, host: Host) {
  // the styles come with the screens (the build puts them beside this file)
  if (!document.querySelector('link[data-accounts-app]')) {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = import.meta.url.replace(/[^/]*$/, 'accounts-app.css');
    l.dataset.accountsApp = '1';
    document.head.append(l);
  }
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: 15000, retry: (n, e: any) => n < 2 && !(e?.status >= 400 && e?.status < 500), refetchOnWindowFocus: true } },
  });
  const router = createMemoryRouter(routes, { initialEntries: [here()] });
  const stop = router.subscribe(s => {
    const h = BASE + s.location.pathname + s.location.search;
    if (location.hash !== h) history.pushState(null, '', h);
  });
  el.classList.add('acx');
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
    el.classList.remove('acx');
  };
}
