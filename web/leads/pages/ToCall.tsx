// To call: late first, then new, then call-backs due; the pool of leads nobody has. Reads itself again every 30 s and
// rings when a new lead comes in.
import { useEffect, useRef, useState } from 'react';
import { useHost } from '../../shared/host.tsx';
import { useChange, useSetup, useToCall } from '../api.ts';
import { useLeadsUi } from '../App.tsx';
import { LeadCard } from '../cards.tsx';
import { ago, plural, when } from '../lib/time.ts';
import type { Access } from '../lib/types.ts';
import { Empty, ErrorLine, Icon, Loading, cx } from '../ui.tsx';

// a short double beep (and a buzz on phones)
export const chime = () => {
  try {
    navigator.vibrate?.([150, 80, 150]);
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext,
      a = new AC(),
      o = a.createOscillator(),
      g = a.createGain();
    o.connect(g);
    g.connect(a.destination);
    o.frequency.value = 740;
    g.gain.setValueAtTime(0.18, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.7);
    o.start();
    o.stop(a.currentTime + 0.7);
  } catch {
    /* no sound */
  }
};
// the tele-callers an admin can filter by
export const useCallers = (admin: boolean) => {
  const s = useSetup(admin);
  return admin && s.data ? s.data.providers.filter(p => s.data!.callers.includes(p.id)) : [];
};

export function ToCall({ acc }: { acc: Access }) {
  const { toast, tenant } = useHost(),
    ui = useLeadsUi(),
    KEY = 'leads-caller:' + tenant();
  const [caller, setCaller] = useState(() => sessionStorage.getItem(KEY) || '');
  const q = useToCall(acc.admin ? caller : ''),
    callers = useCallers(acc.admin);
  const spread = useChange(api => api<{ given: number }>('/leads/spread', { method: 'POST' }));
  const take = useChange((api, id: string) => api(`/leads/${id}/assign`, { method: 'POST', body: { user_id: 'me' } }));
  // a lead the list did not have before: a new one came in
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const ids = new Set([...q.data.rows, ...q.data.pool].map(l => l.id));
    if (seen.current && [...ids].some(x => !seen.current!.has(x))) {
      chime();
      toast('A new lead came in');
    }
    seen.current = ids;
  }, [q.data, toast]);
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorLine error={q.error} />;
  const d = q.data,
    c = d.counts;
  const k = (n: number, label: string, hot = false) => (
    <div className={cx('ld-k', hot && 'hot')}>
      <b>{n}</b>
      <span>{label}</span>
    </div>
  );
  const run = (p: Promise<unknown>, msg: (r: any) => string) => p.then(r => toast(msg(r))).catch(e => toast((e as Error).message));
  return (
    <>
      <div className="ld-bar">
        <div className="ld-ks">
          {k(c.late, 'Late', !!c.late)}
          {k(c.new, 'New')}
          {k(c.due, 'Due now')}
          {k(c.today, 'Later today')}
          {k(d.later, 'Coming days')}
        </div>
        <div className="ld-tools">
          {acc.admin && (
            <select
              id="ldcf"
              aria-label="Tele-caller"
              value={caller}
              onChange={e => {
                seen.current = null; // another list, not new leads
                setCaller(e.target.value);
                sessionStorage.setItem(KEY, e.target.value);
              }}
            >
              <option value="">All tele-callers</option>
              {callers.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="btn" id="ldadd" onClick={() => ui.add()}>
            <Icon name="plus" /> Add lead
          </button>
        </div>
      </div>
      {!!d.pool.length && (
        <div className="card ld-pool">
          <div className="ld-poolh">
            <b>
              {d.pool.length} lead{d.pool.length === 1 ? '' : 's'} nobody has yet
            </b>
            {acc.admin ? (
              <button
                type="button"
                className="btn soft"
                id="ldspread"
                onClick={() => run(spread.mutateAsync(undefined), r => `${plural(r.given, 'lead')} shared out`)}
              >
                <Icon name="users" size={15} /> Share among the tele-callers
              </button>
            ) : (
              <span className="muted small">Take one to call it</span>
            )}
          </div>
          {d.pool.slice(0, 20).map(l => (
            <div className="ld-prow" key={l.id}>
              <button type="button" className="linkbtn" data-open={l.id} onClick={() => ui.open(l.id)}>
                <b>{l.name || 'No name yet'}</b> <span className="ld-ref">{l.ref}</span>{' '}
                <span className="muted small">
                  {l.phone_text} · {ago(l.created_at)}
                </span>
              </button>
              {acc.caller && (
                <button type="button" className="btn" data-take={l.id} onClick={() => run(take.mutateAsync(l.id), () => 'The lead is yours')}>
                  Take
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {c.total > d.rows.length && (
        <p className="muted small ld-cap">
          Showing the {d.rows.length} most urgent of {c.total} leads for today. Call these first; the rest come up as you go.
        </p>
      )}
      <div className="ld-list">
        {d.rows.length ? (
          d.rows.map(l => <LeadCard key={l.id} l={l} admin={acc.admin} />)
        ) : (
          <Empty title="Nothing to call right now">{d.later ? `Next call ${when(d.later_next)}. ` : ''}New WhatsApp leads appear here by themselves.</Empty>
        )}
      </div>
    </>
  );
}
