import { useSyncExternalStore } from 'react';

/** Who is signed in, and on which campus: kept on this device as ONE Desk keeps them ("tok", "tid"). */
const KEY = { token: 'tok', tenant: 'tid' } as const;
let state = { token: read(KEY.token), tenant: read(KEY.tenant) };
const listeners = new Set<() => void>();
function read(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* private mode: kept in memory only */
  }
}
const emit = () => listeners.forEach((l) => l());
export const session = {
  get: () => state,
  signIn(token: string) {
    write(KEY.token, token);
    state = { ...state, token };
    emit();
  },
  signOut() {
    write(KEY.token, null);
    state = { ...state, token: null };
    emit();
  },
  pickCampus(tenant: string | null) {
    write(KEY.tenant, tenant);
    state = { ...state, tenant };
    emit();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
export const useSession = () => useSyncExternalStore(session.subscribe, session.get);

/** Light by day and dark at night (19:00 to 06:00), or the person's own choice: ONE Desk's theme rule. */
export function applyTheme() {
  const m = (read('theme-mode') ?? '').replace(/"/g, '');
  const h = new Date().getHours();
  document.documentElement.dataset.theme = m === 'light' || m === 'dark' ? m : h >= 19 || h < 6 ? 'dark' : 'light';
}
