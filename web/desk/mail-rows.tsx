// A nodal officer's mail threads on the desk Home: in the same table and counts as the tickets, marked Mail.
import { Avatar, shortDate } from '../shared/desk.tsx';
import { LaneChip, SlaChip, StatusPill } from '../mail/core.tsx';

export interface MailWork {
  link: string;
  ref: string;
  title: string;
  where: string;
  requester: string;
  requester_email?: string;
  lane: string;
  sla?: string;
  due_at?: string;
  responded?: boolean;
  status: string;
  updated_at?: string;
  campus_id?: string;
}
const overdue = (w: MailWork) => !w.responded && (['escalated', 'escalated_2'].includes(w.sla || '') || (!!w.due_at && Date.parse(w.due_at) < Date.now()));
// the status tab in view decides which show
export const mailFilter = (items: MailWork[], st: { status?: string; service?: string; q?: string }) =>
  items.filter(w => {
    const s = st.status || 'open';
    if (st.service) return false; // a service filter is for desk tickets
    if (st.q && !`${w.ref} ${w.title} ${w.requester} ${w.requester_email}`.toLowerCase().includes(String(st.q).toLowerCase())) return false;
    return s === 'all'
      ? true
      : s === 'overdue'
        ? overdue(w)
        : s === 'escalated'
          ? ['escalated', 'escalated_2'].includes(w.sla || '')
          : ['open', 'in_progress', 'hold'].includes(s)
            ? w.status === s
            : false;
  });
export const mailCounts = (items: MailWork[]) => ({
  open: items.filter(w => w.status === 'open').length,
  in_progress: items.filter(w => w.status === 'in_progress').length,
  hold: items.filter(w => w.status === 'hold').length,
  overdue: items.filter(overdue).length,
});
const LANE: Record<string, string> = { important: 'Important', needs_reply: 'Needs reply', review: 'Review', auto: 'Auto-handled', noise: 'Noise' };
const Tag = () => <span className="mchip mail">Mail</span>;
export const MailRows = ({ items }: { items: MailWork[] }) => (
  <>
    {items.map(w => (
      <tr key={w.ref} data-href={w.link} className="mrow" onClick={e => !(e.target as HTMLElement).closest('a') && (location.hash = w.link)}>
        <td>
          <a href={w.link} className="tt-main">
            <span className="mono tt-no">{w.ref}</span>
            <b>{w.title}</b>
            <span className="tt-svc">
              <Tag /> {w.where}
            </span>
          </a>
        </td>
        <td>
          <span className="tt-req">
            <Avatar name={w.requester} size={28} />
            <span>{w.requester}</span>
          </span>
        </td>
        <td className="tt-loc">
          <LaneChip l={w.lane} />
        </td>
        <td>
          <SlaChip w={w.sla} due={w.due_at} responded={w.responded} />
        </td>
        <td>
          <span className="tt-st">
            <StatusPill s={w.status} />
          </span>
        </td>
        <td>
          <span className="tt-when">
            <small>{w.responded ? 'Updated' : 'Reply by'}</small>
            {shortDate(w.responded ? w.updated_at : w.due_at)}
          </span>
        </td>
      </tr>
    ))}
  </>
);
export const MailCards = ({ items }: { items: MailWork[] }) => (
  <>
    {items.map(w => (
      <a key={w.ref} className="tcard" href={w.link}>
        <span className="tc-r1">
          <span className="mono tc-no">{w.ref}</span>
          <Tag />
          <span className="sp"></span>
          <SlaChip w={w.sla} due={w.due_at} responded={w.responded} />
          <StatusPill s={w.status} />
        </span>
        <span className="tc-r2">
          <b className="tc-title">{w.title}</b>
          <span className="tc-loc">
            {w.where} · {LANE[w.lane] || w.lane}
          </span>
        </span>
        <span className="tc-r3">
          <Avatar name={w.requester} size={24} />
          <span className="tc-who">{w.requester}</span>
          <span className="tc-when">
            {w.responded ? 'Updated' : 'Reply by'} {shortDate(w.responded ? w.updated_at : w.due_at)}
          </span>
        </span>
      </a>
    ))}
  </>
);
