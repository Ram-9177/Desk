// Food scores (#/c/food), for the food team and admins: Feedback & Scores (overall, per meal, words, trend, comments),
// one meal's entries, Complaints (the tickets) and, for admins, Meals, places & tags.
// What was chosen (tab, dates, mess, opened meal) is kept per campus for this visit: another campus has other messes.
import { useEffect, useState } from 'react';
import type { RouteObject } from 'react-router';
import { useHost } from '../shared/host.tsx';
import { ErrorLine, Loading, TicketCard, cx, todayIST } from '../shared/desk.tsx';
import { useComplaints, useDashboard } from './api.ts';
import { MealView } from './pages/MealView.tsx';
import { Scores } from './pages/Scores.tsx';
import { Settings } from './pages/Settings.tsx';

export interface FoodState {
  tab: 'scores' | 'complaints' | 'settings';
  range: 'day' | 'week' | 'month' | 'custom';
  from?: string;
  to?: string;
  location?: string;
  meal?: string;
}
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const back = (n: number) => {
  const d = new Date(todayIST() + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
export const span = (st: FoodState): [string, string] =>
  st.range === 'day'
    ? [todayIST(), todayIST()]
    : st.range === 'week'
      ? [back(6), todayIST()]
      : st.range === 'month'
        ? [back(29), todayIST()]
        : [st.from || back(6), st.to || todayIST()];
// the remembered state; a report link (#/c/food?from=…&to=…) opens the overview for its dates
function initial(key: string): FoodState {
  let st: FoodState = { tab: 'scores', range: 'week' };
  try {
    st = { ...st, ...JSON.parse(sessionStorage.getItem(key) || 'null') };
  } catch {
    /* defaults */
  }
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  if (isDay(q.get('from'))) {
    st = { ...st, range: 'custom', from: q.get('from')!, to: isDay(q.get('to')) ? q.get('to')! : q.get('from')!, tab: 'scores' };
    delete st.meal;
  }
  if (!isDay(st.from)) delete st.from;
  if (!isDay(st.to)) delete st.to;
  return st;
}

function Food() {
  const { tenant, role, toast } = useHost(),
    admin = role?.() !== 'provider',
    KEY = 'foodf:' + tenant();
  const [st, setSt] = useState<FoodState>(() => initial(KEY));
  const set = (p: Partial<FoodState>) =>
    setSt(o => {
      const n = { ...o, ...p };
      for (const k of Object.keys(p) as (keyof FoodState)[]) if (p[k] === undefined) delete n[k];
      try {
        sessionStorage.setItem(KEY, JSON.stringify(n));
      } catch {
        /* kept for this visit only */
      }
      return n;
    });
  const [from, to] = span(st);
  const dash = useDashboard({ from, to, location: st.location });
  const complaints = useComplaints(st.tab === 'complaints' ? dash.data?.service.id || null : null);
  // a mess or meal remembered from before that this campus does not have (any more) is dropped; a remembered choice
  // that no longer works (old dates, a mess removed) goes back to the last 7 days, with the reason
  useEffect(() => {
    const d = dash.data;
    if (d && st.location && !d.locations.some(l => l.id === st.location)) set({ location: undefined });
    if (d && st.meal && !d.meals.some(m => m.key === st.meal)) set({ meal: undefined });
  }, [dash.data]);
  useEffect(() => {
    if (dash.error && !dash.data && (st.range !== 'week' || st.location || st.meal || st.tab !== 'scores')) {
      toast((dash.error as Error).message);
      setSt({ tab: 'scores', range: 'week' });
      try {
        sessionStorage.setItem(KEY, JSON.stringify({ tab: 'scores', range: 'week' }));
      } catch {
        /* this visit only */
      }
    }
  }, [dash.error]);
  if (dash.isLoading) return <Loading />;
  if (!dash.data) return <ErrorLine error={dash.error} />;
  const d = dash.data;
  const tabs: [FoodState['tab'], string][] = [
    ['scores', 'Feedback & Scores'],
    ['complaints', `Complaints${d.complaints ? ` (${d.complaints})` : ''}`],
    ...(admin ? ([['settings', 'Meals, places & tags']] as [FoodState['tab'], string][]) : []),
  ];
  return (
    <>
      <div className="tabs" data-subnav>
        {tabs.map(([k, l]) => (
          <button key={k} type="button" className={cx('tab', st.tab === k && 'on')} data-t={k} onClick={() => set({ tab: k, meal: undefined })}>
            {l}
          </button>
        ))}
      </div>
      {st.tab === 'complaints' ? (
        <>
          <p className="muted small">Serious problems students reported. Each is a normal ticket: open it to act on it.</p>
          {complaints.isLoading ? (
            <Loading />
          ) : (
            <div className="tgrid">
              {complaints.data?.length ? (
                complaints.data.map(r => <TicketCard key={r.id} r={r} />)
              ) : (
                <div className="empty card" style={{ gridColumn: '1/-1' }}>
                  <p>
                    <b>No complaints.</b>
                  </p>
                </div>
              )}
            </div>
          )}
        </>
      ) : st.tab === 'settings' ? (
        <Settings />
      ) : st.meal ? (
        <MealView meal={st.meal} from={from} to={to} location={st.location} back={() => set({ meal: undefined })} />
      ) : (
        <Scores d={d} st={st} set={set} from={from} to={to} />
      )}
    </>
  );
}
export const routes: RouteObject[] = [{ path: '*', element: <Food /> }];
