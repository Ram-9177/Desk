// The student canteen (#/d/<campus>/canteen…): the menu, the cart, an order's live page and my orders. No login. The
// build makes public/apps/cafeteria-app.js; ONE Desk's router mounts it (public/react.js).
import { useEffect } from 'react';
import type { RouteObject } from 'react-router';
import type { Host } from '../shared/host.tsx';
import { mountApp } from '../shared/mount.tsx';
import { CartPage } from './CartPage.tsx';
import { MenuPage, MinePage } from './MenuPage.tsx';
import { OrderPage } from './OrderPage.tsx';
import { SlugContext } from './data.ts';

function Page({ slug, children }: { slug: string; children: React.ReactNode }) {
  useEffect(() => {
    document.body.className = 'cn-stu'; // canteen-only sizing for kiosks, desktops and phones (styles/25-canteen-devices.css)
  }, []);
  return <SlugContext.Provider value={slug}>{children}</SlugContext.Provider>;
}
export const mount = (el: HTMLElement, host: Host) => {
  const slug = decodeURIComponent(location.hash.split('/')[2] || '').split('?')[0];
  const wrap = (x: React.ReactNode) => <Page slug={slug}>{x}</Page>;
  const routes: RouteObject[] = [
    { path: '/', element: wrap(<MenuPage />) },
    { path: '/cart', element: wrap(<CartPage />) },
    { path: '/mine', element: wrap(<MinePage />) },
    { path: '/o/:id', element: wrap(<OrderPage />) },
    { path: '*', element: wrap(<MenuPage />) },
  ];
  return mountApp(el, host, `#/d/${slug}/canteen`, routes, { push: true });
};
