// A ticket raised from the desk (#/c/new): walk-in, phone or an internal request to another service; the service's own
// questions; photos. And Attention (#/c/attention, admins): reminders due, reopen requests, overdue, escalated, holds
// past their limit, services with no provider, emails that failed.
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MAX_FILES, PRIORITIES, REQUESTOR_TYPES, hasStudent, isGeneral } from '../../public/shared.js';
import { useHost } from '../shared/host.tsx';
import { CardHead, EmptyState, Icon, TicketCard, TicketTable, cap, shortDate, type TicketRow } from '../shared/desk.tsx';
import { CustomFields, TypeFields, collectForm, type Svc } from '../shared/form.tsx';
import { FileButtons, readFiles } from '../shared/files.tsx';

type S2 = Svc & { is_active?: number | boolean; parent_id?: string | null };
export function NewTicket() {
  const { api, toast, role, tenant } = useHost();
  const q = useQuery<S2[]>({ queryKey: ['services', tenant()], queryFn: () => api('/services') });
  const [sid, setSid] = useState(''),
    [internal, setInternal] = useState(false),
    [busy, setBusy] = useState(false);
  const idem = useRef(crypto.randomUUID?.() || String(Date.now()) + Math.random()); // the same form sent twice (a slow line, a second tap) makes one ticket
  if (!q.data) return null;
  // teams that take tickets: active, and (a sub-team) under an active main team
  const services = q.data.filter(s => s.is_active && (!s.parent_id || q.data!.find(p => p.id === s.parent_id)?.is_active));
  if (!services.length)
    return (
      <div className="empty card">
        <Icon name="grid" size={40} />
        <p>
          <b>No services on this campus yet.</b>
        </p>
        <p className="muted">
          A ticket always belongs to a service.{' '}
          {role?.() === 'provider' ? (
            'Ask your admin to add one.'
          ) : (
            <>
              <a href="#/c/services">Add a service</a> first, then come back here.
            </>
          )}
        </p>
      </div>
    );
  const svc = services.find(s => s.id === sid) || services[0],
    sch = svc.form_schema || {},
    gen = isGeneral(sch);
  return (
    <form
      id="f"
      className="card"
      style={{ maxWidth: 720 }}
      onSubmit={async e => {
        e.preventDefault();
        const f = e.currentTarget;
        setBusy(true);
        try {
          const t = await api<{ id: string; ticket_no: string }>('/tickets', {
            method: 'POST',
            body: {
              ...Object.fromEntries(new FormData(f)),
              form_data: collectForm(f, svc),
              idempotency_key: idem.current,
              files: await readFiles(f.querySelectorAll<HTMLInputElement>('.f-nt')),
            },
          });
          toast('Created ' + t.ticket_no);
          location.hash = '#/c/t/' + t.id;
        } catch (er) {
          toast((er as Error).message);
          setBusy(false);
        }
      }}
    >
      <label style={{ marginTop: 0 }}>Kind</label>
      <select name="channel" onChange={e => setInternal(e.target.value === 'internal')}>
        <option value="walk_in">Walk-in (on behalf of a requestor)</option>
        <option value="phone">Phone call</option>
        <option value="internal">Internal request (from me to another service)</option>
      </select>
      <label>Service</label>
      <select name="service_id" id="svc" value={svc.id} onChange={e => setSid(e.target.value)}>
        {services.map(s => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <div id="who" style={{ display: internal ? 'none' : '' }}>
        <div className="row">
          <div>
            <label>Requestor name</label>
            <input name="name" />
          </div>
          <div>
            <label>Type</label>
            <select name="requestor_type">
              {(REQUESTOR_TYPES as string[]).map(t => (
                <option key={t} value={t}>
                  {cap(t)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row">
          <div>
            <label>
              Email <small>(updates go here)</small>
            </label>
            <input name="email" type="email" required={!internal} />
          </div>
          <div>
            <label>Phone</label>
            <input name="phone" />
          </div>
        </div>
        <div className="row" id="idrow" style={{ display: hasStudent(sch) ? 'none' : '' }}>
          <div>
            <label>Roll / emp ID</label>
            <input name="identifier" />
          </div>
          <div>
            <label>Department</label>
            <input name="department" />
          </div>
        </div>
      </div>
      <div id="tfs" key={'t' + svc.id}>
        <TypeFields svc={svc} />
      </div>
      <label>Priority</label>
      <select name="priority" defaultValue="medium">
        {(PRIORITIES as string[]).map(p => (
          <option key={p} value={p}>
            {cap(p)}
          </option>
        ))}
      </select>
      <div id="locrow" style={{ display: gen ? '' : 'none' }}>
        <label>Location</label>
        <input name="location" required={gen} />
      </div>
      <label>Subject</label>
      <input name="subject" required />
      <label>Description</label>
      <textarea name="description" />
      <div id="cf" key={'c' + svc.id}>
        <CustomFields svc={svc} />
      </div>
      <label>
        Photos <small>(up to {MAX_FILES})</small>
      </label>
      <FileButtons id="nt" />
      <p>
        <button className="btn primary big" disabled={busy}>
          <Icon name="send" /> Create ticket
        </button>
      </p>
    </form>
  );
}
interface Att {
  overdue: TicketRow[];
  escalated: TicketRow[];
  stuck_hold: TicketRow[];
  reopen_requests?: TicketRow[];
  no_provider: { name: string; open_count: number }[];
  failed_mail: { id: string; subject: string; recipient: string; last_error?: string }[];
}
export function Attention() {
  const { api, toast, tenant } = useHost();
  const q = useQuery<{ a: Att; rem: { due: { ticket_id: string; ticket_no: string; note: string; subject: string; remind_at: string }[] } }>({
    queryKey: ['attention', tenant()],
    queryFn: async () => {
      const [a, rem] = await Promise.all([api<Att>('/attention'), api('/reminders').catch(() => ({ due: [] }))]);
      return { a, rem };
    },
  });
  if (!q.data) return null;
  const { a, rem } = q.data;
  const sec = (icon: string, title: string, n: number, body: React.ReactNode, hint: string) => (
    <section className="card att">
      <div className="att-h">
        <CardHead icon={icon}>{title}</CardHead>
        <span className={'tab-cnt' + (n ? ' hot' : '')}>{n}</span>
      </div>
      {n ? body : <EmptyState title="All clear" line={hint} />}
    </section>
  );
  const tix = (rows: TicketRow[]) => (
    <>
      <TicketTable rows={rows} />
      <div className="tcards">
        {rows.map(r => (
          <TicketCard key={r.id} r={r} />
        ))}
      </div>
    </>
  );
  return (
    <div className="attp">
      {!!rem.due.length &&
        sec(
          'alarm',
          'My reminders due',
          rem.due.length,
          <div className="att-list">
            {rem.due.map((m, i) => (
              <a key={i} className="att-row" href={`#/c/t/${m.ticket_id}`}>
                <span>
                  <b>{m.note}</b>
                  <span className="psub">
                    #{m.ticket_no} · {m.subject} · {shortDate(m.remind_at)}
                  </span>
                </span>
                <span className="linkbtn">Open the ticket</span>
              </a>
            ))}
          </div>,
          '',
        )}
      {!!a.reopen_requests?.length && sec('history', 'Reopen requests', a.reopen_requests.length, tix(a.reopen_requests), '')}
      {sec('calert', 'Overdue', a.overdue.length, tix(a.overdue), 'No ticket is past its due time.')}
      {sec('bell', 'Escalated', a.escalated.length, tix(a.escalated), 'No open ticket is escalated.')}
      {sec('cpause', 'On hold past the hold limit', a.stuck_hold.length, tix(a.stuck_hold), 'No hold has run past its limit.')}
      {sec(
        'users',
        'Services with no provider',
        a.no_provider.length,
        <div className="att-list">
          {a.no_provider.map((s, i) => (
            <a key={i} className="att-row" href="#/c/services">
              <span>
                <b>{s.name}</b>
                <span className="psub">
                  {s.open_count} active ticket{s.open_count === 1 ? '' : 's'}
                </span>
              </span>
              <span className="linkbtn">Map a provider</span>
            </a>
          ))}
        </div>,
        'Every service has a provider.',
      )}
      {sec(
        'mail',
        'Emails that failed to send',
        a.failed_mail.length,
        <div className="att-list">
          {a.failed_mail.map(n => (
            <div className="att-row" key={n.id}>
              <span>
                <b>{n.subject}</b>
                <span className="psub">
                  {n.recipient} · {n.last_error || ''}
                </span>
              </span>
              <button
                className="btn"
                data-n={n.id}
                onClick={async () => {
                  await api(`/notifications/${n.id}/resend`, { method: 'POST' });
                  toast('Queued');
                  void q.refetch();
                }}
              >
                Resend
              </button>
            </div>
          ))}
        </div>,
        'No email failed.',
      )}
    </div>
  );
}
