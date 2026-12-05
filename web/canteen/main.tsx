// The entry the build makes (public/apps/canteen-app.js): ONE Desk's page for #/c/canteen (and #/c/inventory) mounts it
// (public/react.js).
import { routes } from './App.tsx';
import type { Host } from '../shared/host.tsx';
import { mountApp } from '../shared/mount.tsx';

export const mount = (el: HTMLElement, host: Host) => mountApp(el, host, '#/c/canteen', routes);
