// What ONE Desk hands to the Accounts screens when it mounts them (public/accounts.js): its own API helper (with the
// sign-in, the campus and the offline messages), its toast, its icons and who is signed in. So Accounts signs in, talks
// to the server and looks like the rest of ONE Desk.
import { createContext, useContext } from 'react';

export interface ApiOpts {
  method?: string;
  body?: unknown;
  raw?: boolean;
}
export interface Host {
  api: <T = any>(path: string, opts?: ApiOpts) => Promise<T>;
  toast: (message: string) => void;
  icon: (name: string, size?: number) => string;
  me: () => string;
  tenant: () => string;
}
export const HostContext = createContext<Host | null>(null);
export const useHost = () => {
  const h = useContext(HostContext);
  if (!h) throw new Error('Accounts screens need ONE Desk around them');
  return h;
};
