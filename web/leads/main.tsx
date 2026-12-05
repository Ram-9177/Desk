// The entry the build makes (public/apps/leads-app.js): ONE Desk's page for #/c/leads mounts it (public/leads.js).
import { routes } from './App.tsx';
import type { Host } from '../shared/host.tsx';
import { mountApp } from '../shared/mount.tsx';

export const mount = (el: HTMLElement, host: Host) => mountApp(el, host, '#/c/leads', routes);
