// The desk Home's mail rows: a nodal officer's mail threads in the same table and counts as their tickets (marked
// Mail). The Mail desk itself is React (web/mail/); this stays with the Home until the ticket desk moves too.
import { esc as e } from '../ui/base.js';
import { avatar, pill, shortDate } from '../ui/components.js';

const LANE = { important: 'Important', needs_reply: 'Needs reply', review: 'Review', auto: 'Auto-handled', noise: 'Noise' };
const SLA = {
  on_track: ['On track', 'open'],
  warning: ['Reply soon', 'hold'],
  escalated: ['Escalated', 'overdue'],
  escalated_2: ['Escalated ×2', 'overdue'],
  met: ['Replied', 'closed'],
  breached_met: ['Replied late', 'rejected'],
};
const left = iso => {
  const m = Math.round((Date.parse(iso) - Date.now()) / 6e4),
    a = Math.abs(m),
    t = a >= 1440 ? `${Math.round(a / 1440)}d` : a >= 60 ? `${Math.floor(a / 60)}h ${a % 60 ? (a % 60) + 'm' : ''}`.trim() : `${a}m`;
  return m >= 0 ? `${t} left` : `${t} late`;
};
const slaChip = (w, due, responded) => {
  if (!w) return '';
  const [l, s] = SLA[w] || [w, 'open'];
  return `<span class="mchip sla-${s}" title="${e(l)}">${e(l)}${due && !responded && !['met', 'breached_met'].includes(w) ? ` · ${e(left(due))}` : ''}</span>`;
};
const mailTag = '<span class="mchip mail">Mail</span>';
const statusPill = s => (s === 'forwarded' ? '<span class="pill st"><i class="sdot" style="background:var(--accent)"></i>Forwarded</span>' : pill(s));
const laneChip = l => `<span class="mchip lane-${e(l)}">${e(LANE[l] || l)}</span>`;

/* ================= the desk Home: mail rows in the same table ================= */
// items come from GET /mail/my-work (desk row shape). The status tab in view decides which show.
export const mailFilter = (items, st) =>
  items.filter(w => {
    const s = st.status || 'open',
      overdue = !w.responded && (['escalated', 'escalated_2'].includes(w.sla) || (w.due_at && Date.parse(w.due_at) < Date.now()));
    if (st.service) return false; // a service filter is for desk tickets
    if (st.q && !`${w.ref} ${w.title} ${w.requester} ${w.requester_email}`.toLowerCase().includes(String(st.q).toLowerCase())) return false;
    return s === 'all'
      ? true
      : s === 'overdue'
        ? overdue
        : s === 'escalated'
          ? ['escalated', 'escalated_2'].includes(w.sla)
          : ['open', 'in_progress', 'hold'].includes(s)
            ? w.status === s
            : false;
  });
export const mailCounts = items => ({
  open: items.filter(w => w.status === 'open').length,
  in_progress: items.filter(w => w.status === 'in_progress').length,
  hold: items.filter(w => w.status === 'hold').length,
  overdue: items.filter(w => !w.responded && (['escalated', 'escalated_2'].includes(w.sla) || (w.due_at && Date.parse(w.due_at) < Date.now()))).length,
});
export const mailRows = items =>
  items
    .map(
      w => `<tr data-href="${e(w.link)}" class="mrow">
  <td><a href="${e(w.link)}" class="tt-main"><span class="mono tt-no">${e(w.ref)}</span><b>${e(w.title)}</b><span class="tt-svc">${mailTag} ${e(w.where)}</span></a></td>
  <td><span class="tt-req">${avatar(w.requester, 28)}<span>${e(w.requester)}</span></span></td>
  <td class="tt-loc">${laneChip(w.lane)}</td><td>${slaChip(w.sla, w.due_at, w.responded)}</td><td><span class="tt-st">${statusPill(w.status)}</span></td>
  <td><span class="tt-when"><small>${w.responded ? 'Updated' : 'Reply by'}</small>${shortDate(w.responded ? w.updated_at : w.due_at)}</span></td></tr>`,
    )
    .join('');
export const mailCards = items =>
  items
    .map(
      w => `<a class="tcard" href="${e(w.link)}"><span class="tc-r1"><span class="mono tc-no">${e(w.ref)}</span>${mailTag}<span class="sp"></span>${slaChip(w.sla, w.due_at, w.responded)}${statusPill(w.status)}</span>
  <span class="tc-r2"><b class="tc-title">${e(w.title)}</b><span class="tc-loc">${e(w.where)} · ${e(LANE[w.lane] || w.lane)}</span></span>
  <span class="tc-r3">${avatar(w.requester, 24)}<span class="tc-who">${e(w.requester)}</span><span class="tc-when">${w.responded ? 'Updated' : 'Reply by'} ${shortDate(w.responded ? w.updated_at : w.due_at)}</span></span></a>`,
    )
    .join('');
