import { H, LANES, MODE, e, every, laneChip, sel, slaChip, statusPill } from './core.js';
import { thread } from './thread.js';
import { confirmPage } from './confirm.js';
import { settings } from './settings.js';
import { candidatePage, hrList } from './hr.js';
import { offPage, startPage } from './start.js';

/* ================= routing ================= */
export async function mailPage(main, seg, q) {
  const me = await H.api('/maildesk/me');
  if (me.off) return offPage(main, me);
  if (!me.role) {
    main.innerHTML = `<div class="card">${H.emptyState('No mailboxes for you', 'Ask your admin to add you as a nodal officer of a mailbox.')}</div>`;
    return;
  }
  if (seg[0] === 't') return thread(main, seg[1], me);
  if (seg[0] === 'confirm') return confirmPage(main, me);
  if (seg[0] === 'hr' && seg[1]) return candidatePage(main, seg[1], me);
  if (seg[0] === 'hr') return hrList(main, me);
  if (seg[0] === 'settings') return me.setup ? settings(main, me) : list(main, me, q);
  return list(main, me, q);
}
export const subnav = (
  me,
  on,
) => `<div class="tabs mt-tabs" data-subnav style="margin-bottom:12px"><a class="tab ${on === 'list' ? 'on' : ''}" href="#/c/mail">Mail</a>
  <a class="tab ${on === 'confirm' ? 'on' : ''}" href="#/c/mail/confirm"><span>Confirm auto-replies</span>${me.confirm ? `<span class="cnt">${me.confirm}</span>` : ''}</a>
  ${me.hr ? `<a class="tab ${on === 'hr' ? 'on' : ''}" href="#/c/mail/hr">HR candidates</a>` : ''}
  ${me.setup ? `<a class="tab ${on === 'settings' ? 'on' : ''}" href="#/c/mail/settings">Settings</a>` : ''}</div>`;

/* ================= the mail list ================= */
async function list(main, me) {
  if (!me.channels.length) return startPage(main, me); // nothing set up yet on this campus: the steps, not an empty list
  const st = (() => {
    try {
      return JSON.parse(sessionStorage.getItem('mailf') || '{}');
    } catch {
      return {};
    }
  })();
  st.lane ||= 'needs_reply';
  st.status ||= 'active';
  const draw = async () => {
    const qs = new URLSearchParams(Object.entries(st).filter(([, v]) => v)).toString(),
      d = await H.api('/maildesk/threads?' + qs),
      c = d.counts || {};
    const shadow = me.channels.filter(x => x.mode !== 'live');
    main.innerHTML = `${subnav(me, 'list')}
      ${shadow.length && me.role !== 'officer' ? `<p class="muted small">${shadow.map(x => `${e(x.address)}: ${e(MODE[x.mode])}`).join(' · ')}. Mail of a mailbox in shadow mode is read and sorted here, but no reply is sent and officers do not see it yet.</p>` : ''}
      <div class="card mt"><div class="mt-h"><div class="mt-t"><h2>Mail</h2><span class="mt-n">${d.threads.length} mail${d.threads.length === 1 ? '' : 's'}</span></div>
        <div class="mt-tools"><label class="search">${H.I('search', 18)}<input id="mq" type="search" aria-label="Search mail" placeholder="Search by ${d.threads[0] ? e(d.threads[0].ref.replace(/-\d+$/, '')) + '-…' : 'mail number'}, subject or sender" value="${e(st.q || '')}"></label>
          ${me.channels.length > 1 ? sel('channel', [['', 'All mailboxes'], ...me.channels.map(x => [x.id, x.address])], st.channel, 'id="mch" aria-label="Mailbox"') : ''}
          ${sel(
            'status',
            [
              ['active', 'Open, in progress, on hold'],
              ['closed', 'Closed'],
              ['rejected', 'Rejected'],
              ['forwarded', 'Forwarded to a service'],
              ['all', 'All'],
            ],
            st.status,
            'id="mst" aria-label="Status"',
          )}</div></div>
        <div class="tabs mt-tabs">${[['', 'All lanes'], ...LANES].map(([k, l]) => `<button class="tab ${st.lane === k || (!k && st.lane === 'all') ? 'on' : ''}" data-lane="${k || 'all'}"><span>${l}</span>${k && c[k] ? `<span class="cnt">${c[k]}</span>` : ''}</button>`).join('')}</div>
        ${
          d.threads.length
            ? `<div class="tblbox"><table class="ttable"><thead><tr><th>Mail</th><th>From</th><th>Lane</th><th>Reply target</th><th>Status</th><th>Received</th></tr></thead><tbody>
          ${d.threads
            .map(
              t => `<tr data-href="#/c/mail/t/${e(t.ref)}"><td><a href="#/c/mail/t/${e(t.ref)}" class="tt-main"><span class="mono tt-no">${e(t.ref)}</span><b>${e(t.subject || '(no subject)')}</b><span class="tt-svc">${e(t.address)}${t.n_in > 1 ? ` · ${t.n_in} messages` : ''}${t.mode !== 'live' ? ' · shadow' : ''}</span><span class="muted small">${e(t.preview)}</span></a></td>
            <td><span class="tt-req">${H.avatar(t.requester_name || t.requester_email, 28)}<span>${e(t.requester_name || t.requester_email)}</span></span></td><td>${laneChip(t.lane)}</td>
            <td>${slaChip(t.sla_state, t.first_response_due_at, !!t.first_responded_at)}</td><td>${statusPill(t.status)}</td><td><span class="tt-when">${H.shortDate(t.created_at)}</span></td></tr>`,
            )
            .join('')}</tbody></table></div>
          <div class="tcards">${d.threads
            .map(
              t => `<a class="tcard" href="#/c/mail/t/${e(t.ref)}"><span class="tc-r1"><span class="mono tc-no">${e(t.ref)}</span>${laneChip(t.lane)}<span class="sp"></span>${slaChip(t.sla_state, t.first_response_due_at, !!t.first_responded_at)}${statusPill(t.status)}</span>
            <span class="tc-r2"><b class="tc-title">${e(t.subject || '(no subject)')}</b><span class="tc-loc">${e(t.requester_name || t.requester_email)} · ${e(t.address)}</span></span></a>`,
            )
            .join('')}</div>`
            : `<div class="mt-empty">${H.emptyState('No mail here', 'Nothing matches this lane and filter.')}</div>`
        }</div>`;
    const set = (k, v) => {
      st[k] = v;
      sessionStorage.setItem('mailf', JSON.stringify(st));
      draw();
    };
    main.querySelectorAll('[data-lane]').forEach(b => (b.onclick = () => set('lane', b.dataset.lane)));
    main.querySelectorAll('tr[data-href]').forEach(
      tr =>
        (tr.onclick = ev => {
          if (!ev.target.closest('a')) location.hash = tr.dataset.href;
        }),
    );
    main.querySelector('#mq').onchange = ev => set('q', ev.target.value.trim());
    main.querySelector('#mst').onchange = ev => set('status', ev.target.value);
    if (main.querySelector('#mch')) main.querySelector('#mch').onchange = ev => set('channel', ev.target.value);
  };
  await draw();
  every(30000, draw, '#/c/mail');
}
