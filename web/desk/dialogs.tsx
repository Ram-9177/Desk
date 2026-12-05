// The ticket page's small windows: remind me later, transfer, extend the due time, join another ticket, split a student
// out, answer a reopen request, and share a notice or policy with a reply.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Icon, shortDate, toLocalInput } from '../shared/desk.tsx';

const REMIND: [string, string][] = [
  ['day', 'Tomorrow'],
  ['3days', 'In 3 days'],
  ['week', 'In a week'],
  ['month', 'In a month'],
  ['at', 'Pick a date'],
];
type Save = (f: HTMLFormElement) => Promise<void>;
// one window that saves: the error stays inside it, the window closes when the save worked
export function Win({ ok, onClose, save, children }: { ok: string; onClose: () => void; save: Save; children: React.ReactNode }) {
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok={ok}
      error={err}
      onSubmit={async f => {
        try {
          await save(f);
          (f.closest('dialog') as HTMLDialogElement)?.close();
        } catch (e) {
          setErr((e as Error).message); // an empty message: the check before sending went Back, the window stays
        }
      }}
    >
      {children}
    </Dialog>
  );
}
const el = (f: HTMLFormElement, n: string) => f.elements.namedItem(n) as HTMLInputElement;
// Remind me: when (a day, a week, a month, or a date) and what about. Only the ticket's reminder is saved; its status stays.
export function RemindDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { api, toast } = useHost();
  const [when, setWhen] = useState('week');
  return (
    <Win
      ok="Set reminder"
      onClose={onClose}
      save={async f => {
        const at = el(f, 'at')?.value;
        if (when === 'at' && !at) throw new Error('Pick the date and time');
        const r = await api<{ remind_at: string }>(`/tickets/${id}/reminders`, {
          method: 'POST',
          body: { in: when === 'at' ? null : when, at: when === 'at' ? at : null, note: el(f, 'note').value },
        }); // as typed: the server reads it as campus time
        toast('Reminder set for ' + shortDate(r.remind_at));
        onDone();
      }}
    >
      <h2>Remind me later</h2>
      <p className="muted small">The ticket stays as it is. At that time you get an email and it shows on your Home.</p>
      <label>When</label>
      <div className="whochips remwhen" role="radiogroup" aria-label="When">
        {REMIND.map(([k, l]) => (
          <label key={k}>
            <input type="radio" name="in" value={k} checked={when === k} onChange={() => setWhen(k)} />
            <span className="rtb">{l}</span>
          </label>
        ))}
      </div>
      {/* a date typed and then hidden again is dropped: a hidden box must never stop the form from saving */}
      {when === 'at' && (
        <div id="remat">
          <label htmlFor="remdt">
            Date and time <small>(campus time)</small>
          </label>
          <input type="datetime-local" id="remdt" name="at" required min={toLocalInput(new Date(Date.now() + 5 * 60e3).toISOString())} />
        </div>
      )}
      <label htmlFor="remnote">What should we remind you about?</label>
      <textarea id="remnote" name="note" required maxLength={500} rows={3} placeholder="e.g. Check the new bulb is still working" />
    </Win>
  );
}
type Checked = (to: string, note: string, more?: Record<string, unknown>) => Promise<{ note: string; approved: boolean; typed: string }>;
export function TransferDialog({
  id,
  services,
  onClose,
  checked,
}: {
  id: string;
  services: { id: string; name: string }[];
  onClose: () => void;
  checked: Checked;
}) {
  const { api, toast } = useHost();
  return (
    <Win
      ok="Check and transfer"
      onClose={onClose}
      save={async f => {
        const sid = el(f, 'service_id').value;
        await api(`/tickets/${id}/transfer`, {
          method: 'POST',
          body: { service_id: sid, ...(await checked('transfer', el(f, 'note').value, { service_id: sid })) },
        });
        toast('Transferred');
        location.hash = '#/c';
      }}
    >
      <h2>Transfer ticket</h2>
      <label>To service</label>
      <select name="service_id">
        {services.map(s => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <label>Note</label>
      <textarea name="note" required maxLength={5000} />
      <div className="muted small">
        The requester is emailed this note too, so write it for them as well as for the new team. You see it corrected, inside their email, before it goes.
      </div>
    </Win>
  );
}
export function ExtendDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { api } = useHost();
  return (
    <Win
      ok="Save"
      onClose={onClose}
      save={async f => {
        await api(`/tickets/${id}/extend`, { method: 'POST', body: Object.fromEntries(new FormData(f)) });
        onDone();
      }}
    >
      <h2>Extend due time</h2>
      <label>Hours</label>
      <input name="hours" type="number" min="1" required />
      <label>Reason</label>
      <textarea name="reason" required />
    </Win>
  );
}
// another ticket for the same problem and room: its students move here with their own numbers; the server says why it cannot
export function JoinDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { api, toast } = useHost();
  return (
    <Win
      ok="Join"
      onClose={onClose}
      save={async f => {
        const no = el(f, 'ticket_no').value;
        const res = await api<{ moved: number }>(`/tickets/${id}/join`, { method: 'POST', body: { ticket_no: no } });
        toast(`Joined #${no.trim().replace(/^#/, '')}: ${res.moved} student${res.moved === 1 ? '' : 's'} moved`);
        onDone();
      }}
    >
      <h2>Join another ticket into this one</h2>
      <p className="muted">
        Same service and room only. Its students move here and keep their own numbers; that ticket closes and points here. Each moved student is emailed.
      </p>
      <label>Ticket number to join</label>
      <input name="ticket_no" required inputMode="numeric" autoComplete="off" placeholder="e.g. 0012" />
    </Win>
  );
}
// not the same problem after all: the student gets a ticket of their own, keeping their number; this one counts one fewer
export function SplitDialog({
  id,
  no,
  q,
  onClose,
  onDone,
}: {
  id: string;
  no: string;
  q: { id: string; name: string; ticket_no?: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const { api, toast } = useHost();
  return (
    <Win
      ok="Split out"
      onClose={onClose}
      save={async f => {
        const res = await api<{ ticket_no: string }>(`/tickets/${id}/requestors/${encodeURIComponent(q.id)}/split`, {
          method: 'POST',
          body: { note: el(f, 'note').value },
        });
        toast(`Split out as #${res.ticket_no}`);
        onDone();
      }}
    >
      <h2>
        Split {q.name} out of #{no}?
      </h2>
      <p className="muted">
        Their report becomes a ticket of its own under their number #{q.ticket_no || ''}, with a fresh target from now. Their photos go with it and they are
        emailed.
      </p>
      <label>Note to the student (optional)</label>
      <textarea name="note" placeholder="Why it is a different problem" />
    </Win>
  );
}
export function ReopenDialog({
  id,
  accept,
  onClose,
  onDone,
  checked,
}: {
  id: string;
  accept: boolean;
  onClose: () => void;
  onDone: () => void;
  checked: Checked;
}) {
  const { api, toast } = useHost();
  return (
    <Win
      ok={accept ? 'Accept and reopen' : 'Decline'}
      onClose={onClose}
      save={async f => {
        await api(`/tickets/${id}/reopen-request`, {
          method: 'POST',
          body: { decision: accept ? 'accept' : 'decline', ...(await checked(accept ? 'reopen_accept' : 'reopen_decline', el(f, 'note').value)) },
        });
        toast(accept ? 'Reopened' : 'Kept closed');
        onDone();
      }}
    >
      <h2>{accept ? 'Accept and reopen' : 'Decline the reopen request'}</h2>
      <p className="muted">
        {accept ? 'The ticket opens again with a fresh target. The requester is emailed.' : 'The ticket stays closed. The requester is emailed your note.'}
      </p>
      <label>Note to the requester</label>
      <textarea name="note" required maxLength={5000} placeholder={accept ? 'What happens next' : 'Why it stays closed'} />
      <div className="muted small">You see it corrected, inside their email, before it goes.</div>
    </Win>
  );
}
export interface Shareable {
  id: string;
  kind: string;
  team: string;
  title: string;
  files?: number;
}
// share the team's live notices / policies with the reply: listed in the email as "Please see: …" with a link
export function SharePicker({
  list,
  picked,
  onPick,
  onClose,
}: {
  list: Shareable[];
  picked: Shareable[];
  onPick: (x: Shareable) => void;
  onClose: () => void;
}) {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (d.current && !d.current.open) d.current.showModal?.();
  }, []);
  return createPortal(
    <dialog
      ref={d}
      className="sheet shpick"
      onCancel={e => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="pv-h">
        <b>Share a notice or policy</b>
        <button type="button" className="msheet-x" data-c aria-label="Close" onClick={onClose}>
          <Icon name="x" size={20} />
        </button>
      </div>
      <p className="muted small" style={{ margin: '0 0 10px' }}>
        It goes with your reply: the requester gets a link to it in the email and on their ticket page.
      </p>
      {list.length ? (
        list.map(x => {
          const has = picked.some(y => y.id === x.id);
          return (
            <button key={x.id} type="button" className="shopt" data-sh={x.id} disabled={has} onClick={() => onPick(x)}>
              <Icon name={x.kind === 'policy' ? 'file' : 'notice'} size={18} />
              <span>
                <small>
                  {x.kind === 'policy' ? 'Policy' : 'Notice'} · {x.team}
                  {x.files ? ` · 📎 ${x.files}` : ''}
                </small>
                <b>{x.title}</b>
              </span>
              {has ? <i className="muted small">Added</i> : <Icon name="plus" size={18} />}
            </button>
          );
        })
      ) : (
        <p className="muted">No live notices or policies for this team yet. Post one under More → Notices.</p>
      )}
    </dialog>,
    document.body,
  );
}
