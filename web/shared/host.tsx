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
  // ONE Desk's own page state (who is signed in, their campuses, what the header shows): read, never changed here
  desk?: () => DeskState;
  // a reminder was done: the bell in the header counts again
  bell?: () => void;
}
export interface DeskState {
  me: {
    user: { id: string; name: string; role: string; tenant_id: string };
    tenants: { id: string; name: string; code: string; reopen_window_days?: number; features_on?: string; features_off?: string; [k: string]: unknown }[];
    work?: string[];
  };
  tenant: string;
  multi?: boolean;
  campusAll?: boolean;
  work?: string[];
  depts?: { key: string; name: string }[] | null;
  mailOk?: boolean;
  mailOffHere?: boolean;
}
export const HostContext = createContext<Host | null>(null);
export const useHost = () => {
  const h = useContext(HostContext);
  if (!h) throw new Error('These screens need ONE Desk around them');
  return h;
};
