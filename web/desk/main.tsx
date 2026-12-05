// The ticket desk: Home (#/c), one ticket (#/c/t/<id>), a new ticket (#/c/new) and Attention (#/c/attention). The build
// makes public/apps/desk-app.js; ONE Desk's page mounts it inside its header and menu (public/react.js).
import { useParams, type RouteObject } from 'react-router';
import type { Host } from '../shared/host.tsx';
import { mountApp } from '../shared/mount.tsx';
import { Home } from './Home.tsx';
import { Ticket } from './Ticket.tsx';
import { Attention, NewTicket } from './NewTicket.tsx';

const TicketPage = () => {
  const id = useParams().id || '';
  return <Ticket key={id} id={id} />;
};
const routes: RouteObject[] = [
  { path: '/t/:id', element: <TicketPage /> },
  { path: '/new', element: <NewTicket /> },
  { path: '/attention', element: <Attention /> },
  { path: '*', element: <Home /> },
];
export const mount = (el: HTMLElement, host: Host) => mountApp(el, host, '#/c', routes);
