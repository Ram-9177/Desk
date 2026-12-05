// The Leads screens: the tabs (To call, All leads, Reports or My numbers, Set up), one lead open on top, adding a lead.
// After tapping Call, coming back to ONE Desk from the phone app opens that lead again, to log how the call went.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, type RouteObject } from 'react-router';
import { useAccess } from './api.ts';
import { AddLead } from './AddLead.tsx';
import { LeadDialog } from './LeadDialog.tsx';
import type { Access } from './lib/types.ts';
import { AllLeads } from './pages/AllLeads.tsx';
import { Report } from './pages/Report.tsx';
import { Setup } from './pages/Setup.tsx';
import { ToCall } from './pages/ToCall.tsx';
import { Empty, ErrorLine, Loading, cx } from './ui.tsx';

interface LeadsUi {
  open: (id: string, focusLog?: boolean) => void;
  add: () => void;
  called: (id: string) => void;
}
const UiContext = createContext<LeadsUi>({ open: () => {}, add: () => {}, called: () => {} });
export const useLeadsUi = () => useContext(UiContext);

type Tab = 'tocall' | 'all' | 'report' | 'setup';
export const tabsOf = (acc: Access): [Tab, string][] =>
  [
    acc.use && (['tocall', 'To call'] as [Tab, string]),
    acc.use && (['all', 'All leads'] as [Tab, string]),
    acc.use && (['report', acc.admin ? 'Reports' : 'My numbers'] as [Tab, string]),
    acc.admin && (['setup', 'Set up'] as [Tab, string]),
  ].filter((x): x is [Tab, string] => !!x);
const lastTab = () => {
  try {
    return JSON.parse(localStorage.getItem('leads-tab') || 'null') as Tab | null;
  } catch {
    return null;
  }
};

function Shell() {
  const acc = useAccess(),
    nav = useNavigate(),
    here = useLocation().pathname.split('/')[1] as Tab | '';
  const [lead, setLead] = useState<{ id: string; log?: boolean } | null>(null),
    [adding, setAdding] = useState(false);
  // after tapping Call: when the person comes back from the phone app, the lead opens again to log the call
  const pending = useRef<{ id: string; at: number; away?: boolean } | null>(null);
  useEffect(() => {
    const back = () => {
      const p = pending.current;
      if (!p) return;
      if (document.hidden) return void (p.away = true);
      if (p.away && Date.now() - p.at < 3 * 36e5 && !document.querySelector('dialog[open]')) {
        pending.current = null;
        setTimeout(() => setLead({ id: p.id }), 300);
      }
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  const called = useCallback((id: string) => void (pending.current = { id, at: Date.now() }), []);
  const ui = useMemo<LeadsUi>(() => ({ open: (id, log) => setLead({ id, log }), add: () => setAdding(true), called }), [called]);
  if (acc.isLoading) return <Loading />;
  if (!acc.data) return <ErrorLine error={acc.error} />;
  const a = acc.data,
    tabs = tabsOf(a);
  if (!tabs.length) return <Empty title="Leads are not set up for you">A campus admin switches Leads on and picks the tele-callers.</Empty>;
  if (!tabs.some(t => t[0] === here)) {
    const want = lastTab();
    return <Navigate to={'/' + (tabs.some(t => t[0] === want) ? want : tabs[0][0])} replace />;
  }
  const page = { tocall: <ToCall acc={a} />, all: <AllLeads acc={a} />, report: <Report acc={a} />, setup: <Setup /> }[here as Tab];
  return (
    <UiContext.Provider value={ui}>
      <div className="tabs" data-subnav>
        {tabs.map(([k, l]) => (
          <button
            key={k}
            type="button"
            className={cx('tab', here === k && 'on')}
            data-t={k}
            onClick={() => {
              localStorage.setItem('leads-tab', JSON.stringify(k));
              nav('/' + k);
            }}
          >
            {l}
            {k === 'tocall' && !!a.due && (
              <>
                {' '}
                <span className="cnt">{a.due}</span>
              </>
            )}
          </button>
        ))}
      </div>
      {page}
      {lead && <LeadDialog key={lead.id + (lead.log ? ':log' : '')} id={lead.id} focusLog={lead.log} onClose={() => setLead(null)} onCall={called} />}
      {adding && <AddLead onClose={() => setAdding(false)} />}
    </UiContext.Provider>
  );
}
export const routes: RouteObject[] = [{ path: '*', element: <Shell /> }];
