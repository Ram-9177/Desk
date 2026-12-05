// What ONE Desk hands to its React screens (Accounts, Leads …) when it mounts them (public/accounts.js, public/leads.js):
// its own API helper (with the sign-in, the campus and the offline messages), its toast, its icons and who is signed in.
// So the screens sign in, talk to the server and look like the rest of ONE Desk.
import { createContext, useContext } from 'react';

export interface ApiOpts {
  method?: string;
  body?: unknown;
  raw?: boolean;
  quiet?: boolean; // no offline toast for a background call
}
export interface Host {
  api: <T = any>(path: string, opts?: ApiOpts) => Promise<T>;
  toast: (message: string, ms?: number) => void; // ms: how long it stays (longer for a message to act on)
  icon: (name: string, size?: number) => string;
  me: () => string;
  tenant: () => string;
  // draw the whole ONE Desk page again (its header follows what changed, e.g. Leads switched on)
  reroute?: () => void;
  // a provider who works on several campuses (tickets then show their campus)
  multi?: () => boolean;
  // the signed-in person's role: super_admin, tenant_admin or provider
  role?: () => string;
}
export const HostContext = createContext<Host | null>(null);
export const useHost = () => {
  const h = useContext(HostContext);
  if (!h) throw new Error('These screens need ONE Desk around them');
  return h;
};
