import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { api, type Me } from './api';
import { session, useSession } from './session';
import { cx } from './ui/kit';

const ROLE: Record<Me['user']['role'], string> = { super_admin: 'Super admin', tenant_admin: 'Campus admin', provider: 'Service provider' };

/** The frame of every screen: the ONE Desk header, the menu this person may use, the campus picker, and the screen. */
export function Shell({ me, children }: { me: Me; children: ReactNode }) {
  const { tenant } = useSession();
  const acc = useQuery({ queryKey: ['accounts-access', tenant], queryFn: () => api<{ use: boolean; admin: boolean; on: boolean }>('/accounts/access') });
  const items: [string, string][] = [['/', 'Home'], ...(acc.data?.use || acc.data?.admin ? ([['/accounts', 'Accounts']] as [string, string][]) : [])];
  const picker = me.user.role === 'super_admin' || me.tenants.length > 1;
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-2">
          <NavLink to="/" className="flex items-center gap-2 font-bold">
            <img src="/logo-mark.png" alt="" className="size-7 rounded-md" />
            ONE Desk
          </NavLink>
          <nav aria-label="Main" className="flex gap-1">
            {items.map(([to, label]) => (
              <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cx('rounded-lg px-3 py-2 text-sm font-semibold', isActive ? 'bg-accent-soft text-accent' : 'text-meta hover:bg-hover hover:text-text')}>
                {label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            {picker && (
              <select aria-label="Campus" className="min-h-9 rounded-lg border border-input bg-surface px-2 text-sm" value={tenant ?? ''} onChange={(e) => session.pickCampus(e.target.value || null)}>
                <option value="">Pick a campus</option>
                {me.tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.code} · {t.name}
                  </option>
                ))}
              </select>
            )}
            <span className="hidden text-right text-sm sm:block">
              <b className="block leading-tight">{me.user.name}</b>
              <span className="text-meta">{ROLE[me.user.role]}</span>
            </span>
            <button type="button" className="min-h-9 rounded-lg px-2 text-sm font-semibold text-meta hover:bg-hover" onClick={() => session.signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">{children}</main>
    </div>
  );
}
