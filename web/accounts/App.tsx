// The Accounts screens: the tab row (only the tabs this person's role allows), and each tab's page under it.
// Addresses are #/c/accounts/<tab>: the browser's Back and a bookmark open the same tab (see main.tsx).
import { createContext, useContext } from 'react';
import { Navigate, NavLink, Outlet, type RouteObject } from 'react-router';
import { useAccess } from './api.ts';
import type { Access, Perm } from './lib/types.ts';
import { Empty, ErrorLine, Icon, Loading } from './ui/index.tsx';
import Vouchers from './pages/Vouchers.tsx';
import VoucherForm, { EditVoucher } from './pages/VoucherForm.tsx';
import { CashBook, Dashboard } from './pages/Reports.tsx';
import { VendorPage, Vendors } from './pages/Vendors.tsx';
import { History, Masters, People, Setup } from './pages/Admin.tsx';

const CanContext = createContext<Access['can'] | null>(null);
export const useCan = () => useContext(CanContext)!;
// [address, tab label, icon, the permission it needs]
const TABS: [string, string, string, Perm | null][] = [
  ['vouchers', 'Vouchers', 'list', null],
  ['new', 'New voucher', 'plus', 'create'],
  ['dashboard', 'Dashboard', 'chart', 'dashboard'],
  ['cashbook', 'Cash book', 'book', 'cash_book'],
  ['vendors', 'Vendors', 'building', 'vendors_view'],
  ['masters', 'Heads & blocks', 'grid', 'masters'],
  ['people', 'People', 'users', 'people'],
  ['setup', 'Set up', 'settings', 'setup'],
  ['history', 'History', 'history', 'audit'],
];
function Shell() {
  const acc = useAccess();
  if (acc.isLoading) return <Loading />;
  if (!acc.data) return <ErrorLine error={acc.error} />;
  const a = acc.data;
  if (!a.use)
    return (
      <Empty
        title={a.on ? 'You have no Accounts role on this campus' : 'Accounts is not turned on for this campus'}
        line={a.on ? 'Your Accounts admin gives people a role in Accounts → People.' : 'The super admin turns it on in Tenants → Features.'}
      />
    );
  return (
    <CanContext.Provider value={a.can}>
      <div className="flex items-center justify-between gap-2.5">
        <nav className="tabs min-w-0 flex-1" data-subnav aria-label="Accounts">
          {TABS.filter(t => !t[3] || a.can[t[3]]).map(([to, label, icon]) => (
            <NavLink key={to} to={to} className={({ isActive }) => `tab inline-flex items-center gap-1 ${isActive ? 'on' : ''}`}>
              <Icon name={icon} size={15} /> {label}
            </NavLink>
          ))}
        </nav>
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-[var(--text-meta)]" title="Your Accounts role">
          <Icon name="shield" size={14} /> {a.role_text}
        </span>
      </div>
      <div className="mt-2.5">
        <Outlet />
      </div>
    </CanContext.Provider>
  );
}
// a tab whose permission this person lacks (an old bookmark) goes to the vouchers
function Need({ perm, children }: { perm: Perm; children: React.ReactNode }) {
  return useCan()[perm] ? children : <Navigate to="/vouchers" replace />;
}
export const routes: RouteObject[] = [
  {
    path: '/',
    element: <Shell />,
    children: [
      { index: true, element: <Navigate to="vouchers" replace /> },
      { path: 'vouchers', element: <Vouchers /> },
      {
        path: 'new',
        element: (
          <Need perm="create">
            <VoucherForm key="new" />
          </Need>
        ),
      },
      { path: 'edit/:id', element: <EditVoucher /> },
      {
        path: 'dashboard',
        element: (
          <Need perm="dashboard">
            <Dashboard />
          </Need>
        ),
      },
      {
        path: 'cashbook',
        element: (
          <Need perm="cash_book">
            <CashBook />
          </Need>
        ),
      },
      {
        path: 'vendors',
        element: (
          <Need perm="vendors_view">
            <Vendors />
          </Need>
        ),
      },
      {
        path: 'vendors/:id',
        element: (
          <Need perm="vendors_view">
            <VendorPage />
          </Need>
        ),
      },
      {
        path: 'masters',
        element: (
          <Need perm="masters">
            <Masters />
          </Need>
        ),
      },
      {
        path: 'people',
        element: (
          <Need perm="people">
            <People />
          </Need>
        ),
      },
      {
        path: 'setup',
        element: (
          <Need perm="setup">
            <Setup />
          </Need>
        ),
      },
      {
        path: 'history',
        element: (
          <Need perm="audit">
            <History />
          </Need>
        ),
      },
      { path: '*', element: <Navigate to="/vouchers" replace /> },
    ],
  },
];
