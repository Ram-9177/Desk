// The canteen desk (#/c/canteen): a tab for each job (Counter, Orders, Kitchen, Tables, Inventory, Menu, Reports,
// Printers, Set up), shown by what the person may do. Someone with several canteen jobs gets a switcher, and each job
// shows only its own tabs (admins and managers keep every tab). The counter and kitchen computers can be print stations.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { Loading, cx } from '../shared/desk.tsx';
import { ls } from './lib/core.ts';
import { startStation, type PrintCfg } from './lib/print.ts';
import { StationButton, StationDialog, TabError, UpiDialog, type UpiAsk } from './ui.tsx';
import { Orders } from './tabs/Orders.tsx';
import { Kitchen } from './tabs/Kitchen.tsx';
import { Tables } from './tabs/Tables.tsx';
import { Counter } from './tabs/Counter.tsx';
import { Printers } from './tabs/Printers.tsx';
import { Setup } from './tabs/Setup.tsx';
import { Report } from './tabs/Report.tsx';
import { Inventory } from './tabs/Inventory.tsx';
import { Menu } from './tabs/Menu.tsx';

export interface Access {
  can: Record<string, boolean>;
  setup?: boolean;
  job?: string | null;
  also?: string[];
  roles?: string[];
  tenant?: { id: string; name: string };
  [k: string]: unknown;
}
// What the desk keeps between visits to a tab (search, the counter's cart, open filters): per campus, for this visit
export const kept = {
  tid: '',
  S_find: '',
  kotSeen: null as string[] | null,
  posCart: {} as Record<string, number>,
  posLast: null as unknown,
  openDone: false,
  posCat: 'all',
  invQ: '',
  invCat: '',
  invLow: false,
};
const resetKept = (tid: string) =>
  Object.assign(kept, { tid, S_find: '', kotSeen: null, posCart: {}, posLast: null, openDone: false, posCat: 'all', invQ: '', invCat: '', invLow: false });

interface Ctx {
  acc: Access;
  can: Record<string, boolean>;
  // the open tab's print settings and canteen name, for the printer dialog
  setPrint: (pr: PrintCfg, name: string) => void;
  upiCheck: (amount: number, upiId: string, ref0?: string, orderId?: string) => Promise<{ ref: string } | null>;
  head: ReactNode; // the role switcher, the printer row and the tabs, above every tab
}
const CanteenContext = createContext<Ctx | null>(null);
export const useCanteen = () => useContext(CanteenContext)!;

const ROLE: Record<string, [string, string[]]> = {
  counter: ['Counter', ['counter', 'orders', 'tables']],
  kitchen: ['Kitchen', ['kitchen']],
  inventory: ['Inventory', ['inventory']],
  owner: ['Owner / reports', ['report']],
  manager: ['Menu & settings', ['menu', 'printers', 'tables']],
};
const TABS: Record<string, () => ReactNode> = {
  counter: () => <Counter />,
  orders: () => <Orders />,
  kitchen: () => <Kitchen />,
  tables: () => <Tables />,
  inventory: () => <Inventory />,
  menu: () => <Menu />,
  report: () => <Report />,
  printers: () => <Printers />,
  setup: () => <Setup />,
};

function Canteen() {
  const { api, tenant } = useHost(),
    tid = tenant();
  if (kept.tid !== tid) resetKept(tid);
  useEffect(() => {
    document.body.classList.add('cn-page'); // canteen-only sizing (styles/25-canteen-devices.css); ONE Desk resets body classes on the next page
  }, []);
  const accQ = useQuery<Access>({ queryKey: ['canteen', tid, 'access'], queryFn: () => api<Access>('/canteen/access') });
  const [want] = useState(() => {
    const w = sessionStorage.getItem('canteen-go'); // #/c/inventory lands on the Inventory tab
    sessionStorage.removeItem('canteen-go');
    return w;
  });
  const acc = accQ.data;
  const plan = useMemo(() => {
    if (!acc) return null;
    const can = acc.can || {},
      anyCan = (pre: string) => Object.keys(can).some(k => k.startsWith(pre) && can[k]);
    const allTabs = [
      can.pos && ['counter', 'Counter (POS)'],
      can.orders && ['orders', 'Orders'],
      can.kitchen && ['kitchen', 'Kitchen (KOT)'],
      (can.tables || can.settings_tables) && ['tables', 'Tables'],
      anyCan('inv_') && ['inventory', 'Inventory'],
      (anyCan('menu_') || anyCan('settings_')) && ['menu', 'Menu'],
      can.reports && ['report', 'Reports'],
      can.settings_print && ['printers', 'Printers'],
      acc.setup && ['setup', 'Set up'],
    ].filter((x): x is [string, string] => !!x);
    // several roles: a switcher, and each role shows only its own tabs; a screen no role covers goes with Menu & settings (or Owner, or the first role)
    const myRoles = acc.job && acc.job !== 'manager' && !(acc.also || []).includes('manager') ? (acc.roles || []).filter(r => ROLE[r]) : ([] as string[]);
    const roleTabs = Object.fromEntries(myRoles.map(r => [r, allTabs.filter(t => ROLE[r][1].includes(t[0]))]));
    const spare = allTabs.filter(t => !myRoles.some(r => roleTabs[r].includes(t))),
      home = myRoles.find(r => r === 'manager') || myRoles.find(r => r === 'owner') || myRoles[0];
    if (home) roleTabs[home].push(...spare);
    return { can, allTabs, myRoles, roleTabs };
  }, [acc]);
  const roleKey = 'canteen-role:' + tid;
  const [role, setRole] = useState<string | null>(null),
    [tab, setTab] = useState<string | null>(null);
  // the first role and tab: the one a link asked for, else the one used last, else the person's main job
  useEffect(() => {
    if (!acc || !plan) return;
    const { myRoles, roleTabs, allTabs } = plan,
      jobRole = ({ counter: 'counter', kitchen: 'kitchen', inventory: 'inventory', owner: 'owner' } as Record<string, string>)[acc.job || ''];
    const r =
      myRoles.length > 1
        ? [want && myRoles.find(x => roleTabs[x].some(t => t[0] === want)), ls.get<string | null>(roleKey, null), jobRole].find(
            x => x && myRoles.includes(x) && roleTabs[x].length,
          ) || myRoles.find(x => roleTabs[x].length)!
        : null;
    const tabKey = 'canteen-tab' + (r ? '-role-' + r : acc.job && acc.job !== 'manager' ? '-' + acc.job : ''),
      first = ({ counter: 'counter', owner: 'report', inventory: 'inventory', kitchen: 'kitchen' } as Record<string, string>)[acc.job || ''] || 'orders';
    const st = want || ls.get(tabKey, first),
      tabs = r ? roleTabs[r] : allTabs;
    setRole(r);
    setTab(tabs.some(t => t[0] === st) ? st : tabs[0]?.[0] || '');
  }, [acc, plan]);
  const [pr, setPr] = useState<{ pr: PrintCfg; name: string } | null>(null),
    [stDlg, setStDlg] = useState(false),
    [upi, setUpi] = useState<UpiAsk | null>(null);
  const stOk = !!(plan?.can.print_bill || plan?.can.kitchen);
  useEffect(() => {
    if (stOk) startStation(api);
  }, [stOk, api]);
  if (accQ.isLoading || (acc && tab === null)) return <Loading />;
  if (!acc || !plan) return <TabError error={accQ.error} />;
  const tabs = role ? plan.roleTabs[role] : plan.allTabs;
  if (!tab || !tabs.length)
    return (
      <div className="card empty">
        <span className="et">Canteen is not set up for you</span>
        <span>The super admin switches the canteen on and gives each person their canteen job and features.</span>
      </div>
    );
  const pick = (t: string) => {
    setTab(t);
    ls.set(role ? 'canteen-tab-role-' + role : 'canteen-tab' + (acc.job && acc.job !== 'manager' ? '-' + acc.job : ''), t);
  };
  const roles = plan.myRoles.filter(r => plan.roleTabs[r].length);
  const head = (
    <>
      {role && (
        <div className="cn-roles" role="group" aria-label="Work as">
          {roles.map((r, k) => (
            <button
              key={r}
              type="button"
              className={cx('cn-role', r === role && 'on')}
              data-role={r}
              aria-pressed={r === role}
              onClick={() => {
                if (r === role) return;
                ls.set(roleKey, r);
                const t = plan.roleTabs[r][0][0];
                ls.set('canteen-tab-role-' + r, t);
                setRole(r);
                setTab(t);
              }}
              onKeyDown={e => {
                const d = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
                if (!d) return;
                e.preventDefault();
                const all = [...document.querySelectorAll<HTMLButtonElement>('.cn-roles [data-role]')];
                all[(k + d + all.length) % all.length]?.focus();
              }}
            >
              {ROLE[r][0]}
            </button>
          ))}
        </div>
      )}
      {stOk && ['counter', 'orders', 'kitchen'].includes(tab) && (
        <div className="cn-strow">
          <StationButton onOpen={() => setStDlg(true)} />
        </div>
      )}
      {tabs.length > 1 && (
        <div className="tabs" data-subnav>
          {tabs.map(([k, l]) => (
            <button key={k} type="button" className={cx('tab', tab === k && 'on')} data-t={k} onClick={() => pick(k)}>
              {l}
            </button>
          ))}
        </div>
      )}
    </>
  );
  const ctx: Ctx = {
    acc,
    can: plan.can,
    setPrint: (p, name) => setPr(o => (o && o.pr === p && o.name === name ? o : { pr: p, name })),
    upiCheck: (amount, upiId, ref0, orderId) => new Promise(done => setUpi({ amount, upiId, ref0, orderId, done })),
    head,
  };
  return (
    <CanteenContext.Provider value={ctx}>
      <div key={tab + (role || '')}>{TABS[tab]?.()}</div>
      {stDlg && <StationDialog pr={pr?.pr || { paper: '80', kot_to: 'counter' }} name={pr?.name || ''} onClose={() => setStDlg(false)} />}
      {upi && <UpiDialog ask={upi} onClose={() => setUpi(null)} />}
    </CanteenContext.Provider>
  );
}
export const routes: RouteObject[] = [{ path: '*', element: <Canteen /> }];
