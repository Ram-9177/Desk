import { PRIORITIES, REQUESTOR_TYPES, MAX_FILES, hasStudent, isGeneral } from '../shared.js';
import { $, esc, toast } from '../ui/base.js';
import {
  I,
  S,
  api,
  cap,
  cardHeading,
  collectForm,
  customFields,
  emptyState,
  fileButtons,
  formVals,
  readFiles,
  shortDate,
  typeFields,
  wireFiles,
} from '../ui/components.js';
import { ticketCard, ticketTable } from './queue.js';

export async function newTicket(main) {
  // teams that take tickets: active, and (a sub-team) under an active main team
  const every = await api('/services'),
    services = every.filter(s => s.is_active && (!s.parent_id || every.find(p => p.id === s.parent_id)?.is_active));
  const idem = crypto.randomUUID?.() || String(Date.now()) + Math.random(); // the same form sent twice (a slow line, a second tap) makes one ticket
  if (!services.length) {
    main.innerHTML = `<div class="empty card">${I('grid', 40)}<p><b>No services on this campus yet.</b></p>
    <p class="muted">A ticket always belongs to a service. ${S.me.user.role === 'provider' ? 'Ask your admin to add one.' : '<a href="#/c/services">Add a service</a> first, then come back here.'}</p></div>`;
    return;
  }
  main.innerHTML = `<form id="f" class="card" style="max-width:720px">
    <label style="margin-top:0">Kind</label><select name="channel"><option value="walk_in">Walk-in (on behalf of a requestor)</option><option value="phone">Phone call</option><option value="internal">Internal request (from me to another service)</option></select>
    <label>Service</label><select name="service_id" id="svc">${services.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
    <div id="who"><div class="row"><div><label>Requestor name</label><input name="name"></div><div><label>Type</label><select name="requestor_type">${REQUESTOR_TYPES.map(t => `<option value="${t}">${cap(t)}</option>`).join('')}</select></div></div>
    <div class="row"><div><label>Email <small>(updates go here)</small></label><input name="email" type="email" required></div><div><label>Phone</label><input name="phone"></div></div>
    <div class="row" id="idrow"><div><label>Roll / emp ID</label><input name="identifier"></div><div><label>Department</label><input name="department"></div></div></div><div id="tfs"></div>
    <label>Priority</label><select name="priority">${PRIORITIES.map(p => `<option value="${p}" ${p === 'medium' ? 'selected' : ''}>${cap(p)}</option>`).join('')}</select>
    <div id="locrow"><label>Location</label><input name="location" required></div><label>Subject</label><input name="subject" required><label>Description</label><textarea name="description"></textarea>
    <div id="cf"></div><label>Photos <small>(up to ${MAX_FILES})</small></label>${fileButtons('nt')}<p><button class="btn primary big">${I('send')} Create ticket</button></p></form>`;
  wireFiles('nt');
  const svcOf = () => services.find(s => s.id === $('#svc').value);
  const drawCf = () => {
    const s = svcOf(),
      sch = s.form_schema || {};
    $('#cf').innerHTML = customFields(s);
    $('#tfs').innerHTML = typeFields(s);
    $('#locrow').style.display = isGeneral(sch) ? '' : 'none';
    $('#f').location.required = isGeneral(sch);
    $('#idrow').style.display = hasStudent(sch) ? 'none' : '';
  };
  drawCf();
  $('#svc').onchange = drawCf;
  $('#f').channel.onchange = e => {
    const internal = e.target.value === 'internal';
    $('#who').style.display = internal ? 'none' : '';
    $('#f').email.required = !internal;
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try {
      const t = await api('/tickets', {
        method: 'POST',
        body: {
          ...formVals(e.target),
          form_data: collectForm(e.target, svcOf()),
          idempotency_key: idem,
          files: await readFiles(document.querySelectorAll('.f-nt')),
        },
      });
      toast('Created ' + t.ticket_no);
      location.hash = '#/c/t/' + t.id;
    } catch (er) {
      toast(er.message);
    }
  };
}

export async function attention(main) {
  const [a, rem] = await Promise.all([api('/attention'), api('/reminders').catch(() => ({ due: [] }))]);
  const sec = (icon, title, n, body, hint) =>
    `<section class="card att"><div class="att-h">${cardHeading(icon, title)}<span class="tab-cnt ${n ? 'hot' : ''}">${n}</span></div>${n ? body : emptyState('All clear', hint)}</section>`;
  const tix = rows => `${ticketTable(rows)}<div class="tcards">${rows.map(ticketCard).join('')}</div>`;
  main.innerHTML = `<div class="attp">
    ${rem.due.length ? sec('alarm', 'My reminders due', rem.due.length, `<div class="att-list">${rem.due.map(m => `<a class="att-row" href="#/c/t/${m.ticket_id}"><span><b>${esc(m.note)}</b><span class="psub">#${esc(m.ticket_no)} · ${esc(m.subject)} · ${shortDate(m.remind_at)}</span></span><span class="linkbtn">Open the ticket</span></a>`).join('')}</div>`, '') : ''}
    ${a.reopen_requests?.length ? sec('history', 'Reopen requests', a.reopen_requests.length, tix(a.reopen_requests), '') : ''}
    ${sec('calert', 'Overdue', a.overdue.length, tix(a.overdue), 'No ticket is past its due time.')}
    ${sec('bell', 'Escalated', a.escalated.length, tix(a.escalated), 'No open ticket is escalated.')}
    ${sec('cpause', 'On hold past the hold limit', a.stuck_hold.length, tix(a.stuck_hold), 'No hold has run past its limit.')}
    ${sec('users', 'Services with no provider', a.no_provider.length, `<div class="att-list">${a.no_provider.map(s => `<a class="att-row" href="#/c/services"><span><b>${esc(s.name)}</b><span class="psub">${s.open_count} active ticket${s.open_count === 1 ? '' : 's'}</span></span><span class="linkbtn">Map a provider</span></a>`).join('')}</div>`, 'Every service has a provider.')}
    ${sec('mail', 'Emails that failed to send', a.failed_mail.length, `<div class="att-list">${a.failed_mail.map(n => `<div class="att-row"><span><b>${esc(n.subject)}</b><span class="psub">${esc(n.recipient)} · ${esc(n.last_error || '')}</span></span><button class="btn" data-n="${n.id}">Resend</button></div>`).join('')}</div>`, 'No email failed.')}</div>`;
  main.querySelectorAll('.ttable tbody tr').forEach(tr => {
    tr.onclick = e => {
      if (!e.target.closest('a')) location.hash = '#/c/t/' + tr.dataset.id;
    };
  });
  main.querySelectorAll('[data-n]').forEach(
    b =>
      (b.onclick = async () => {
        await api(`/notifications/${b.dataset.n}/resend`, { method: 'POST' });
        toast('Queued');
        attention(main);
      }),
  );
}
