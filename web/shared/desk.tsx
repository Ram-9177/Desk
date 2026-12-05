// ONE Desk's own small components for the React screens, drawn with its CSS (pills, tiles, avatars, ticket cards), so a
// screen moved to React looks exactly like the rest of the desk. The rules come from public/shared.js, the one copy
// the server and the browser share.
import type { ReactNode } from 'react';
import { ACTIVE, STATUS_INFO } from '../../public/shared.js';
import { useHost } from './host.tsx';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const cap = (s: unknown) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const yearIST = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d);
// "5 Dec 2026, 4:30 pm" in India time
export const fmt = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—';
// "5 Dec, 4:30 pm" (the year only when it is not this year)
export const shortDate = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    ...(yearIST(d) === yearIST(new Date()) ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
};
// a YYYY-MM-DD day as people read it: 26 Nov (with the year when it is not this year)
export const ymdLabel = (ymd: string | null | undefined) =>
  /^\d{4}-\d{2}-\d{2}$/.test(ymd || '')
    ? new Date(ymd + 'T12:00:00Z').toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
        ...(ymd!.slice(0, 4) !== String(new Date().getFullYear()) ? { year: 'numeric' } : {}),
      })
    : ymd || '';
export const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

// ONE Desk's own icons (its icon set comes in through the host)
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const { icon } = useHost();
  return <span style={{ display: 'contents' }} aria-hidden="true" dangerouslySetInnerHTML={{ __html: icon(name, size) }} />;
}
const TONE: Record<string, string> = {
  notice: 'amber',
  clock: 'amber',
  bell: 'amber',
  alarm: 'amber',
  cpause: 'amber',
  star: 'amber',
  utensils: 'amber',
  user: 'blue',
  history: 'blue',
  file: 'blue',
  mail: 'blue',
  calendar: 'blue',
  home: 'blue',
  chart: 'blue',
  ticket: 'blue',
  users: 'violet',
  grid: 'violet',
  building: 'violet',
  settings: 'slate',
  download: 'green',
  pencil: 'green',
  ccheck: 'green',
  shield: 'green',
  check: 'green',
  flag: 'rose',
  calert: 'rose',
  alert: 'rose',
  swap: 'teal',
  eye: 'teal',
  copy: 'slate',
  plus: 'blue',
};
export const Tile = ({ icon, size = 16 }: { icon: string; size?: number }) => (
  <span className={`tile t-${TONE[icon] || 'slate'}`}>
    <Icon name={icon} size={size} />
  </span>
);
export const CardHead = ({ icon, children }: { icon: string; children: ReactNode }) => (
  <div className="chead">
    <Tile icon={icon} />
    <span>{children}</span>
  </div>
);
const ST_VAR: Record<string, string> = { open: 'open', in_progress: 'progress', hold: 'hold', closed: 'closed', overdue: 'overdue' };
const ST_LABEL: Record<string, string> = { overdue: 'Overdue', escalated: 'Escalated', queued: 'In queue' };
export const Pill = ({ s }: { s: string }) => (
  <span className={`pill st s-${s}`}>
    <i className="sdot" style={{ background: `var(--st-${ST_VAR[s] || 'neutral'})` }} />
    {(STATUS_INFO as Record<string, string[]>)[s]?.[0] || ST_LABEL[s] || s}
  </span>
);
export const PriorityTag = ({ p, asPill }: { p: string; asPill?: boolean }) => (
  <span className={cx('ptag', `pr-${p}`, asPill && 'pv')}>
    <Icon name="flag" size={12} />
    {cap(p)}
  </span>
);
export const RtBadge = ({ t }: { t?: string | null }) => (t ? <span className={`rtb rt-${t}`}>{cap(t)}</span> : null);
const initialsOf = (n: unknown) =>
  String(n || '?')
    .trim()
    .split(/\s+/)
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
export const Avatar = ({ name, size = 36, variant = 'neutral' }: { name: string; size?: number; variant?: string }) => (
  <span className={cx('av', `av-${size}`, variant !== 'neutral' && 'av-' + variant)} aria-hidden="true">
    {initialsOf(name)}
  </span>
);
export const EmptyState = ({ title, line }: { title: ReactNode; line?: ReactNode }) => (
  <div className="empty">
    <span className="et">{title}</span>
    {line && <span>{line}</span>}
  </div>
);
export const Loading = () => <p className="muted">Loading…</p>;
export const ErrorLine = ({ error }: { error: unknown }) => <p className="err">{(error as Error)?.message || 'Could not load'}</p>;

// ---------- a ticket in a list (the same card as the desk's Home) ----------
export interface TicketRow {
  id: string;
  ticket_no: string;
  tenant_id?: string;
  campus_code?: string;
  subject: string;
  service?: string;
  location?: string;
  problem_label?: string;
  priority: string;
  status: string;
  kind?: string;
  requestor: string;
  requestor_type?: string;
  affected_count?: number;
  created_at: string;
  due_at?: string | null;
  hold_due_at?: string | null;
  closed_at?: string | null;
  lands_at?: string | null;
  reopen_requested_at?: string | null;
  escalated_at?: string | null;
  escalated_name?: string | null;
  queued?: boolean | number;
  overdue?: boolean;
  is_internal?: number | boolean;
}
const isOverdue = (r: TicketRow) =>
  r.kind === 'suggestion' ? false : (r.overdue ?? (ACTIVE.includes(r.status) && !!r.due_at && r.due_at < new Date().toISOString()));
export const ticketStatus = (r: TicketRow) => (isOverdue(r) ? 'overdue' : r.status);
// what the card's foot says: [label, date, icon, closed-like]
export function ticketWhen(r: TicketRow): [string, string | null | undefined, string, boolean] {
  const now = new Date().toISOString(),
    holdOver = r.status === 'hold' && r.hold_due_at && r.hold_due_at < now;
  if (r.kind === 'suggestion' && [...ACTIVE, 'hold'].includes(r.status)) return ['Suggested', r.created_at, 'idea', false];
  if (r.reopen_requested_at && r.status === 'closed') return ['Reopen asked', r.reopen_requested_at, 'history', false];
  return r.queued
    ? ['Reaches the team', r.lands_at, 'clock', false]
    : ACTIVE.includes(r.status)
      ? [isOverdue(r) ? 'Overdue since' : 'Due', r.due_at, 'clock', false]
      : r.status === 'hold'
        ? [holdOver ? 'Hold overdue since' : 'Resume by', r.hold_due_at, 'pause', false]
        : [r.status === 'closed' ? 'Closed' : 'Rejected', r.closed_at, r.status === 'closed' ? 'check' : 'xmark', true];
}
export const TicketFlags = ({ r }: { r: TicketRow }) => (
  <>
    {r.kind === 'suggestion' && (
      <span className="pill sugg">
        <Icon name="idea" size={12} />
        Suggestion
      </span>
    )}
    {r.reopen_requested_at && r.status === 'closed' && <span className="pill reoq">Reopen requested</span>}
    {r.escalated_at && [...ACTIVE, 'hold'].includes(r.status) && (
      <span className="pill" title={`Escalated to ${r.escalated_name || ''}`}>
        Escalated
      </span>
    )}
    {!!r.queued && <span className="pill">In queue</span>}
    {!!r.is_internal && <span className="pill">Internal</span>}
  </>
);
export const TicketPeople = ({ r }: { r: TicketRow }) => (
  <>
    {r.requestor}
    {(r.affected_count || 0) > 1 && ` + ${r.affected_count! - 1} more`}
    {r.requestor_type && r.requestor_type !== 'student' && (
      <>
        {' '}
        <RtBadge t={r.requestor_type} />
      </>
    )}
  </>
);
export function useTicketLink() {
  const { multi, tenant } = useHost();
  return (r: TicketRow) => `#/c/t/${r.id}${multi?.() && r.tenant_id && r.tenant_id !== tenant() ? `?c=${r.tenant_id}` : ''}`;
}
export function TicketCard({ r }: { r: TicketRow }) {
  const { multi } = useHost(),
    link = useTicketLink(),
    w = ticketWhen(r);
  return (
    <a className={cx('tcard', r.status === 'rejected' && 'dim')} href={link(r)} data-id={r.id}>
      <span className="tc-r1">
        <span className="mono tc-no">#{r.ticket_no}</span>
        {multi?.() && r.campus_code && <span className="campb">{r.campus_code}</span>}
        <PriorityTag p={r.priority} />
        <span className="sp" />
        <TicketFlags r={r} />
        <Pill s={ticketStatus(r)} />
      </span>
      <span className="tc-r2">
        <b className="tc-title">{r.subject}</b>
        <span className="tc-loc">{[r.service, r.location, r.problem_label].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="tc-r3">
        <Avatar name={r.requestor} size={24} />
        <span className="tc-who">
          <TicketPeople r={r} />
        </span>
        <span className={cx('tc-when', w[3] && 'done')}>
          <Icon name={w[2] === 'xmark' ? 'x' : w[2]} size={14} />
          {w[0]} {shortDate(w[1])}
        </span>
      </span>
    </a>
  );
}
// a file from an address that needs the sign-in (a CSV report): fetched with it, then saved
export async function download(api: ReturnType<typeof useHost>['api'], path: string, name: string) {
  const r = await api<Response>(path, { raw: true });
  if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message || 'Could not download');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await r.blob());
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 4000);
}
// StatusIcon: a circle icon stroked in the darker status colour
const ST_ICON: Record<string, string> = { open: 'cdot', in_progress: 'cplay', hold: 'cpause', closed: 'ccheck', overdue: 'calert', rejected: 'cx' };
export const StatusIcon = ({ s, size = 18 }: { s: string; size?: number }) => (
  <span className="sicon" style={{ color: ST_VAR[s] ? `var(--st-${ST_VAR[s]}-icon)` : 'var(--st-neutral)' }} aria-hidden="true">
    <Icon name={ST_ICON[s] || 'cdot'} size={size} />
  </span>
);
// working minutes as people say them: 3h 20m, 45m
export const fmtLeft = (m: number) => {
  m = Math.abs(Math.round(m));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm' : ''}`.trim() : `${m}m`;
};
// a date and time box in India time, like every date the desk shows, whatever zone the computer's clock is in
export const toLocalInput = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : '';
// ---------- tickets as a table (desktop); the cards (phones) are TicketCard ----------
export function TicketTable({ rows, extra }: { rows: TicketRow[]; extra?: ReactNode }) {
  const { multi } = useHost(),
    link = useTicketLink();
  return (
    <div className="tblbox">
      <table className="ttable">
        <thead>
          <tr>
            <th>Ticket</th>
            <th>Requester</th>
            <th>Location</th>
            <th>Priority</th>
            <th>Status</th>
            <th>Due / closed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const w = ticketWhen(r);
            return (
              <tr
                key={r.id}
                data-id={r.id}
                className={r.status === 'rejected' ? 'dim' : ''}
                onClick={e => !(e.target as HTMLElement).closest('a') && (location.hash = link(r))}
              >
                <td>
                  <a href={link(r)} className="tt-main">
                    <span className="mono tt-no">#{r.ticket_no}</span>
                    {multi?.() && r.campus_code && <span className="campb">{r.campus_code}</span>}
                    <b>{r.subject}</b>
                    <span className="tt-svc">{r.service}</span>
                  </a>
                </td>
                <td>
                  <span className="tt-req">
                    <Avatar name={r.requestor} size={28} />
                    <span>
                      <TicketPeople r={r} />
                    </span>
                  </span>
                </td>
                <td className="tt-loc">{[r.location, r.problem_label].filter(Boolean).join(' · ') || '—'}</td>
                <td>
                  <PriorityTag p={r.priority} />
                </td>
                <td>
                  <span className="tt-st">
                    <Pill s={ticketStatus(r)} />
                    <TicketFlags r={r} />
                  </span>
                </td>
                <td>
                  <span className={cx('tt-when', w[3] && 'done')}>
                    <small>{w[0]}</small>
                    {shortDate(w[1])}
                  </span>
                </td>
              </tr>
            );
          })}
          {extra}
        </tbody>
      </table>
    </div>
  );
}
