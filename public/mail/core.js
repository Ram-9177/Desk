// Mail desk screens (#/c/mail…): the shared mailboxes handled inside ONE Desk. Shown only when the campus has the
// Mail desk on (Tenants → Features) and the person has a mail role; otherwise nothing here is ever drawn.
//   #/c/mail              mail list by lane (Important, Needs reply, Review, Auto, Noise) with SLA chips
//   #/c/mail/t/1001       one thread (MAIL-1001): the messages, reply box (sent from the mailbox), notes, status, Forward to service
//   #/c/mail/confirm      auto-replies waiting for a click
//   #/c/mail/settings     mailboxes, officers, response targets, templates, rules, AI providers
// Nodal officers also see their mail rows on the desk Home, in the same table as their tickets (mailRows / mailCards below).
// app.js hands in its helpers so this file looks and behaves like the rest of ONE Desk.
export let H; // { api, esc, toast, I, dlg, pill, avatar, emptyState, shortDate, cardHeading, customFields, typeFields, collectForm, isGeneral }
export const initMail = h => {
  H = h;
};
export const LANES = [
  ['important', 'Important'],
  ['needs_reply', 'Needs reply'],
  ['review', 'Review'],
  ['auto', 'Auto-handled'],
  ['noise', 'Noise'],
];
const LANE = Object.fromEntries(LANES);
const SLA = {
  on_track: ['On track', 'open'],
  warning: ['Reply soon', 'hold'],
  escalated: ['Escalated', 'overdue'],
  escalated_2: ['Escalated ×2', 'overdue'],
  met: ['Replied', 'closed'],
  breached_met: ['Replied late', 'rejected'],
};
export const STATUS = { open: 'Open', in_progress: 'In progress', hold: 'On hold', closed: 'Closed', rejected: 'Rejected', forwarded: 'Forwarded' };
export const ROLE = { nodal: 'Nodal officer', escalation: 'Escalation officer' };
export const MODE = { off: 'Off', shadow: 'Shadow (read and sort only)', live: 'Live' };
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const e = v => H.esc(v);
const left = iso => {
  if (!iso) return '';
  const m = Math.round((Date.parse(iso) - Date.now()) / 6e4),
    a = Math.abs(m),
    t = a >= 1440 ? `${Math.round(a / 1440)}d` : a >= 60 ? `${Math.floor(a / 60)}h ${a % 60 ? (a % 60) + 'm' : ''}`.trim() : `${a}m`;
  return m >= 0 ? `${t} left` : `${t} late`;
};
export const slaChip = (w, due, responded) => {
  if (!w) return '';
  const [l, s] = SLA[w] || [w, 'open'];
  return `<span class="mchip sla-${s}" title="${e(l)}">${e(l)}${due && !responded && !['met', 'breached_met'].includes(w) ? ` · ${e(left(due))}` : ''}</span>`;
};
export const mailTag = '<span class="mchip mail">Mail</span>';
export const statusPill = s => (s === 'forwarded' ? '<span class="pill st"><i class="sdot" style="background:var(--accent)"></i>Forwarded</span>' : H.pill(s));
export const laneChip = l => `<span class="mchip lane-${e(l)}">${e(LANE[l] || l)}</span>`;
export const sel = (name, opts, cur, extra = '') =>
  `<select name="${name}" ${extra}>${opts.map(([v, l]) => `<option value="${e(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${e(l)}</option>`).join('')}</select>`;
export let pollT = null;
export const every = (ms, fn, hash) => {
  clearInterval(pollT);
  pollT = setInterval(() => {
    if (location.hash.split('?')[0] !== hash) return clearInterval(pollT);
    if (!document.hidden) fn();
  }, ms);
};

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
  <td><span class="tt-req">${H.avatar(w.requester, 28)}<span>${e(w.requester)}</span></span></td>
  <td class="tt-loc">${laneChip(w.lane)}</td><td>${slaChip(w.sla, w.due_at, w.responded)}</td><td><span class="tt-st">${statusPill(w.status)}</span></td>
  <td><span class="tt-when"><small>${w.responded ? 'Updated' : 'Reply by'}</small>${H.shortDate(w.responded ? w.updated_at : w.due_at)}</span></td></tr>`,
    )
    .join('');
export const mailCards = items =>
  items
    .map(
      w => `<a class="tcard" href="${e(w.link)}"><span class="tc-r1"><span class="mono tc-no">${e(w.ref)}</span>${mailTag}<span class="sp"></span>${slaChip(w.sla, w.due_at, w.responded)}${statusPill(w.status)}</span>
  <span class="tc-r2"><b class="tc-title">${e(w.title)}</b><span class="tc-loc">${e(w.where)} · ${e(LANE[w.lane] || w.lane)}</span></span>
  <span class="tc-r3">${H.avatar(w.requester, 24)}<span class="tc-who">${e(w.requester)}</span><span class="tc-when">${w.responded ? 'Updated' : 'Reply by'} ${H.shortDate(w.responded ? w.updated_at : w.due_at)}</span></span></a>`,
    )
    .join('');
