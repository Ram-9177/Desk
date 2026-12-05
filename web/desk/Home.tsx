// The desk Home (#/c): a greeting, this week's progress ring and the status counts, reminders due, reopen requests and
// the daily queue, then My tickets (a table on desktops, cards on phones) with search, service, status tabs and CSV. A
// nodal officer's mail threads sit in the same list, marked Mail. On "All my campuses" every campus the provider works
// on is shown, with campus and department chips. It reads itself again every 30 s, never while someone is typing.
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost, type DeskState } from '../shared/host.tsx';
import { EmptyState, Icon, StatusIcon, Tile, TicketCard, TicketTable, shortDate, type TicketRow } from '../shared/desk.tsx';
import { MailCards, MailRows, mailCounts, mailFilter, type MailWork } from './mail-rows.tsx';

interface St {
  status: string;
  q?: string;
  service?: string;
  campus?: string;
  dept?: string;
}
const Ring = ({ pct, size, stroke }: { pct: number; size: number; stroke: number }) => {
  const r = (size - stroke) / 2,
    c = 2 * Math.PI * r;
  return (
    <span className="pring" style={{ width: size, height: size }} role="img" aria-label={`${pct}% of this week's tickets closed`}>
      <svg width={size} height={size} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="#EEF0F3" strokeWidth={stroke} fill="none" />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke="var(--accent)"
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <b>{pct}%</b>
    </span>
  );
};
interface HomeData {
  rows0: TicketRow[];
  rep: { counts?: Record<string, number> };
  fair: { me?: { eligible: boolean; score: number; rank: number; tickets: number } | null; cfg?: { min_tickets: number } };
  rem: { due: { id: string; ticket_id: string; ticket_no: string; note: string; subject: string; remind_at: string }[]; upcoming: unknown[] };
  mail: MailWork[] | null;
  depts: { key: string; name: string }[];
}
export function Home() {
  const { api, toast, desk, bell, tenant } = useHost();
  const S = desk!() as DeskState;
  const services = useQuery<{ id: string; name: string }[]>({ queryKey: ['services', tenant()], queryFn: () => api('/services') }).data || [];
  const [st, setSt] = useState<St>(() => JSON.parse(sessionStorage.getItem('qf') || '{"status":"open"}'));
  const [more, setMore] = useState(false);
  const fq = useRef<HTMLInputElement>(null);
  const set = (k: keyof St, v: string) =>
    setSt(o => {
      const n = { ...o, [k]: v };
      sessionStorage.setItem('qf', JSON.stringify(n));
      return n;
    });
  const every = !!(S.campusAll && S.multi);
  const qs = new URLSearchParams(Object.entries(st).filter(([k, v]) => v && k !== 'campus' && k !== 'dept') as [string, string][]).toString(),
    scope = (every ? '&campus=all' : '') + (every && st.dept ? `&dept=${encodeURIComponent(st.dept)}` : '');
  // "All my campuses": the tickets of every campus the provider works on, the counts added up (a campus chip narrows the list)
  const q = useQuery<HomeData>({
    queryKey: ['home', tenant(), qs, scope],
    queryFn: async () => {
      const [rows0, rep, fair, rem, mail, depts] = await Promise.all([
        api<TicketRow[]>('/tickets?' + qs + scope),
        api('/reports?days=7&for=home' + scope),
        api('/fair').catch(() => ({ me: null })),
        api('/reminders').catch(() => ({ due: [], upcoming: [] })),
        every || (S.mailOk && !S.mailOffHere) ? api<MailWork[]>('/maildesk/my-work' + (every ? '?campus=all' : '')).catch(() => null) : null,
        every ? (S.depts ??= await api('/depts?campus=all').catch(() => [])) : [],
      ]);
      return { rows0, rep, fair, rem, mail, depts: depts || [] };
    },
    placeholderData: p => p,
  });
  // read again every 30 s, never while someone is typing or choosing, nor with a window open
  useEffect(() => {
    const t = setInterval(() => {
      if (
        location.hash === '#/c' &&
        !document.hidden &&
        !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') &&
        !document.querySelector('dialog[open]')
      )
        void q.refetch();
    }, 30000);
    return () => clearInterval(t);
  }, [q]);
  if (!q.data) return q.error ? <p className="err">{(q.error as Error).message}</p> : null;
  const { rows0, rep, fair, rem, mail } = q.data,
    fm = fair.me;
  // a nodal officer's mail threads sit in the same table and counts as the tickets (marked Mail); off, the Home is as before
  const rows = every && st.campus ? rows0.filter(r => r.tenant_id === st.campus) : rows0;
  const mailAll = mail || [],
    mailIn = mail && !(every && st.dept) ? mailFilter(mailAll, st).filter(w => !(every && st.campus) || w.campus_id === st.campus) : [],
    mc: Record<string, number> = mail ? mailCounts(mailAll) : {};
  const c = { ...(rep.counts || {}) };
  for (const k of ['open', 'in_progress', 'hold', 'overdue']) if (mc[k]) c[k] = (c[k] || 0) + mc[k];
  const done = c.closed_period || 0,
    total = done + (c.open || 0) + (c.in_progress || 0) + (c.hold || 0),
    pct = total ? Math.round((100 * done) / total) : 0;
  const now = new Date(),
    h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now)),
    greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const day = (o: Intl.DateTimeFormatOptions) => now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', ...o }),
    tn = S.me.tenants.find(t => t.id === S.tenant);
  const cell = (k: string, label: string, n: number | undefined, cap: string) => (
    <button type="button" className={'stcell' + (st.status === k ? ' on' : '')} data-s={k} aria-pressed={st.status === k} onClick={() => set('status', k)}>
      <span className="stl">
        <StatusIcon s={k} />
        {label}
      </span>
      <b className={k === 'overdue' && (n || 0) > 0 ? 'hot' : ''}>{n || 0}</b>
      <span className="stc">{cap}</span>
    </button>
  );
  const counts: Record<string, number | undefined> = {
    open: c.open,
    in_progress: c.in_progress,
    hold: c.hold,
    overdue: c.overdue,
    queued: c.queued,
    reopen: c.reopen_requests,
    suggestions: c.suggestions,
  };
  const tabs = [
    ['all', 'All'],
    ['open', 'Open'],
    ['in_progress', 'In progress'],
    ['hold', 'On hold'],
    ['overdue', 'Overdue'],
    ['reopen', 'Reopen requests'],
    ['escalated', 'Escalated'],
    ['suggestions', 'Suggestions'],
    ['closed', 'Closed'],
    ['rejected', 'Rejected'],
    ['queued', 'In queue'],
  ].filter(([k]) => k !== 'reopen' || counts[k] || st.status === k);
  // Export CSV: exactly the tickets of the tab, service and search in view (a search still being typed counts too), all details
  const csv = async (e: React.MouseEvent) => {
    e.preventDefault();
    const f = { ...st, q: fq.current?.value.trim() || '' };
    const r = await api<Response>('/tickets.csv?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]), { raw: true });
    if (!r.ok) return toast('Could not export. Please try again.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await r.blob());
    a.download = /filename="?([^";]+)"?/.exec(r.headers.get('content-disposition') || '')?.[1] || 'tickets.csv';
    a.click();
    toast('CSV downloaded: the tickets in this view, with all their details');
    if (f.q !== (st.q || '')) set('q', f.q);
  };
  return (
    <div className="home">
      <div className="greet">
        <div>
          <div className="eyebrow">
            <span className="d-only">
              {day({ weekday: 'long', day: 'numeric', month: 'long' })} · {every ? 'All my campuses' : tn?.name || ''}
            </span>
            <span className="m-only">
              {day({ weekday: 'short', day: 'numeric', month: 'short' })} · {every ? 'All' : tn?.code || ''}
            </span>
          </div>
          <h1>
            {greet}, {S.me.user.name.split(' ')[0]}
          </h1>
        </div>
        <div className="greet-r">
          {fm && (
            <a href="#/c/me" className="ptschip" aria-label={`Fair Score ${fm.eligible ? fm.score : 'not ranked yet'}. Open my score`}>
              <Icon name="star" size={16} />
              <span>{fm.eligible ? `${fm.score.toFixed(0)} · #${fm.rank}` : `${fm.tickets}/${fair.cfg?.min_tickets} tickets`}</span>
            </a>
          )}
          <a href="#/c/new" className="btn primary d-only">
            <Icon name="plus" size={16} />
            New ticket
          </a>
        </div>
      </div>
      <div className="ovr">
        <div className="card wk">
          <span className="d-only">
            <Ring pct={pct} size={88} stroke={8} />
          </span>
          <span className="m-only">
            <Ring pct={pct} size={64} stroke={7} />
          </span>
          <div>
            <div className="eyebrow up">This week</div>
            <div className="wk-l">
              {done} of {total} tickets closed
            </div>
            <div className="wk-s d-only">{total - done} still open this week</div>
          </div>
        </div>
        <div className="card stcard">
          {cell('open', 'Open', c.open, 'Awaiting action')}
          {cell('in_progress', 'In progress', c.in_progress, 'Being worked on')}
          {cell('hold', 'On hold', c.hold, 'Paused, clock stopped')}
          {cell('closed', 'Closed', c.closed_period, 'Last 7 days')}
          {cell('overdue', 'Overdue', c.overdue, 'Past SLA due time')}
          <a className="stcell viewrep m-only" href="#/c/reports">
            View reports <Icon name="chev" size={16} />
          </a>
        </div>
      </div>
      {!!rem.due.length && (
        <section className="card rembox" aria-labelledby="remT">
          <div className="chead" id="remT">
            <Tile icon="alarm" />
            <span>Reminders due</span>
            <span className="cnt">{rem.due.length}</span>
            <span className="sp"></span>
            {!!rem.upcoming.length && <span className="muted small">{rem.upcoming.length} later</span>}
          </div>
          {rem.due.map(m => (
            <div className="remrow due" key={m.id}>
              <a href={`#/c/t/${m.ticket_id}`}>
                <span className="mono">#{m.ticket_no}</span> <b>{m.note}</b>
                <span className="psub">
                  {m.subject} · {shortDate(m.remind_at)}
                </span>
              </a>
              <button
                type="button"
                className="btn"
                data-remdone={m.id}
                onClick={async () => {
                  try {
                    await api(`/reminders/${m.id}/done`, { method: 'POST' });
                    toast('Reminder done');
                    bell?.();
                    void q.refetch();
                  } catch (er) {
                    toast((er as Error).message);
                  }
                }}
              >
                <Icon name="check" size={16} />
                Done
              </button>
            </div>
          ))}
        </section>
      )}
      {!!c.reopen_requests && (
        <button type="button" className="queuebar reobar" data-s="reopen" onClick={() => set('status', 'reopen')}>
          <Icon name="history" size={20} />
          <span>
            <b>
              {c.reopen_requests} reopen request{c.reopen_requests === 1 ? '' : 's'} waiting for you
            </b>
            <span className="small">A requester says it is not fixed. Open the ticket to accept or decline; you can reply with a note first.</span>
          </span>
          <Icon name="chev" size={18} />
        </button>
      )}
      {!!c.queued && (
        <button type="button" className="queuebar" data-s="queued" onClick={() => set('status', 'queued')}>
          <Icon name="clock" size={20} />
          <span>
            <b>
              {c.queued} ticket{c.queued === 1 ? '' : 's'} waiting in the queue
            </b>
            <span className="small">Your team's tickets for today are full. These reach you on the next working days, a day's worth at a time.</span>
          </span>
          <Icon name="chev" size={18} />
        </button>
      )}
      <div className="card mt">
        <div className="mt-h">
          <div className="mt-t">
            <h2>My tickets</h2>
            <span className="mt-n">
              {rows.length} ticket{rows.length === 1 ? '' : 's'}
              {mailIn.length ? ` · ${mailIn.length} mail${mailIn.length === 1 ? '' : 's'}` : ''}
            </span>
            <button
              type="button"
              className="iconbtn m-only"
              id="fsvb"
              aria-label="Filter by service"
              aria-expanded={more}
              onClick={() => {
                setMore(!more);
                if (!more) setTimeout(() => document.getElementById('fsv')?.focus());
              }}
            >
              <Icon name="filter" size={20} />
            </button>
          </div>
          <div className="mt-tools">
            <label className="search">
              <Icon name="search" size={18} />
              <input
                id="fq"
                ref={fq}
                type="search"
                aria-label="Search tickets"
                placeholder="Search by ID, subject or person"
                defaultValue={st.q || ''}
                onKeyDown={e => e.key === 'Enter' && set('q', e.currentTarget.value)}
                onBlur={e => e.currentTarget.value !== (st.q || '') && set('q', e.currentTarget.value)}
              />
            </label>
            {every && (
              <select id="fdp" aria-label="Department" value={st.dept || ''} onChange={e => set('dept', e.target.value)}>
                <option value="">All my departments</option>
                {q.data.depts.map(d => (
                  <option key={d.key} value={d.key}>
                    {d.name}
                  </option>
                ))}
              </select>
            )}
            <div className={'mt-more' + (more ? ' open' : '')} hidden={every}>
              <select id="fsv" aria-label="Service" value={st.service || ''} onChange={e => set('service', e.target.value)}>
                <option value="">All my services</option>
                {services.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <a href={`/api/tickets.csv?${qs}`} id="csv" className="btn" onPointerDown={e => e.preventDefault()} onClick={e => void csv(e)}>
                <Icon name="download" size={16} />
                Export CSV
              </a>
            </div>
          </div>
        </div>
        <div className="tabs mt-tabs">
          {tabs.map(([k, l]) => (
            <button key={k} className={'tab' + (st.status === k ? ' on' : '')} data-s={k} onClick={() => set('status', k)}>
              <span>{l}</span>
              {!!counts[k] && <span className="cnt">{counts[k]}</span>}
            </button>
          ))}
        </div>
        {every && (
          <div className="mt-camps" role="group" aria-label="Campus">
            {[
              ['', 'All campuses', rows0.length] as [string, string, number],
              ...(S.work || []).map(
                id => [id, S.me.tenants.find(t => t.id === id)?.code || '', rows0.filter(r => r.tenant_id === id).length] as [string, string, number],
              ),
            ].map(([id, l, n]) => (
              <button key={id} type="button" className={'tab' + ((st.campus || '') === id ? ' on' : '')} data-camp={id} onClick={() => set('campus', id)}>
                {l} <span className="cnt">{n}</span>
              </button>
            ))}
          </div>
        )}
        {rows.length || mailIn.length ? (
          <>
            <TicketTable rows={rows} extra={<MailRows items={mailIn} />} />
            <div className="tcards">
              {rows.map(r => (
                <TicketCard key={r.id} r={r} />
              ))}
              <MailCards items={mailIn} />
            </div>
          </>
        ) : (
          <div className="mt-empty">
            <EmptyState title="No tickets here" line="Nothing matches this filter. Try another status or clear the search." />
          </div>
        )}
      </div>
    </div>
  );
}
