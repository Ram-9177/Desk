import { ACTIVE } from '../shared.js';
import { $, esc, mailJs, toast } from '../ui/base.js';
import { I, S, api, avatar, dlg, emptyState, pill, priorityTag, rtBadge, shortDate, statusIcon, tile, toLocalInput } from '../ui/components.js';
import { bellDot, tenantObj } from '../ui/nav.js';
import { fillStrip, quickStrip } from '../ui/today.js';

// One ticket as a card: state strip, number + labels, subject, service, requestor, location, due / resume time.
// ---------- tickets as a table (desktop) and as cards (phones) ----------
export const yearIST = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(d);
// what the last column / card foot says: [label, date, icon, isClosedLike]
function ticketWhen(r) {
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
const isOverdue = r => (r.kind === 'suggestion' ? false : (r.overdue ?? (ACTIVE.includes(r.status) && !!r.due_at && r.due_at < new Date().toISOString()))); // lists that come without the flag
export const ticketStatus = r => (isOverdue(r) ? 'overdue' : r.status); // an open ticket past its due time shows as Overdue
const ticketFlags = r =>
  `${r.kind === 'suggestion' ? `<span class="pill sugg">${I('idea', 12)}Suggestion</span>` : ''}${r.reopen_requested_at && r.status === 'closed' ? '<span class="pill reoq">Reopen requested</span>' : ''}${r.escalated_at && [...ACTIVE, 'hold'].includes(r.status) ? `<span class="pill" title="Escalated to ${esc(r.escalated_name || '')}">Escalated</span>` : ''}${r.queued ? '<span class="pill">In queue</span>' : ''}${r.is_internal ? '<span class="pill">Internal</span>' : ''}`;
const ticketPeople = r =>
  `${esc(r.requestor)}${r.affected_count > 1 ? ` + ${r.affected_count - 1} more` : ''}${r.requestor_type && r.requestor_type !== 'student' ? ' ' + rtBadge(r.requestor_type) : ''}`;
// One ticket as a card: one link to the ticket (phones, and the short lists on other screens)
// on "All my campuses" a ticket shows its campus, and opening it switches to that campus (?c=)
const tLink = r => `#/c/t/${r.id}${S.multi && r.tenant_id && r.tenant_id !== S.tenant ? `?c=${r.tenant_id}` : ''}`;
const campBadge = r => (S.multi && r.campus_code ? `<span class="campb">${esc(r.campus_code)}</span>` : ''); // anyone working on several campuses always sees whose ticket it is
export function ticketCard(r) {
  const w = ticketWhen(r);
  return `<a class="tcard ${r.status === 'rejected' ? 'dim' : ''}" href="${tLink(r)}" data-id="${r.id}">
    <span class="tc-r1"><span class="mono tc-no">#${r.ticket_no}</span>${campBadge(r)}${priorityTag(r.priority)}<span class="sp"></span>${ticketFlags(r)}${pill(ticketStatus(r))}</span>
    <span class="tc-r2"><b class="tc-title">${esc(r.subject)}</b><span class="tc-loc">${esc([r.service, r.location, r.problem_label].filter(Boolean).join(' · '))}</span></span>
    <span class="tc-r3">${avatar(r.requestor, 24)}<span class="tc-who">${ticketPeople(r)}</span><span class="tc-when ${w[3] ? 'done' : ''}">${I(w[2] === 'xmark' ? 'x' : w[2], 14)}${w[0]} ${shortDate(w[1])}</span></span></a>`;
}
export function ticketTable(rows, extra = '') {
  // extra: rows of another kind in the same table (mail threads on the Home)
  return `<div class="tblbox"><table class="ttable"><thead><tr><th>Ticket</th><th>Requester</th><th>Location</th><th>Priority</th><th>Status</th><th>Due / closed</th></tr></thead><tbody>
    ${rows
      .map(r => {
        const w = ticketWhen(r);
        return `<tr data-id="${r.id}" class="${r.status === 'rejected' ? 'dim' : ''}">
      <td><a href="${tLink(r)}" class="tt-main"><span class="mono tt-no">#${r.ticket_no}</span>${campBadge(r)}<b>${esc(r.subject)}</b><span class="tt-svc">${esc(r.service)}</span></a></td>
      <td><span class="tt-req">${avatar(r.requestor, 28)}<span>${ticketPeople(r)}</span></span></td>
      <td class="tt-loc">${esc([r.location, r.problem_label].filter(Boolean).join(' · ')) || '—'}</td>
      <td>${priorityTag(r.priority)}</td><td><span class="tt-st">${pill(ticketStatus(r))}${ticketFlags(r)}</span></td>
      <td><span class="tt-when ${w[3] ? 'done' : ''}"><small>${w[0]}</small>${shortDate(w[1])}</span></td></tr>`;
      })
      .join('')}${extra}</tbody></table></div>`;
}
// progress ring: starts at 12 o'clock, round caps
const ringSvg = (pct, size, stroke) => {
  const r = (size - stroke) / 2,
    c = 2 * Math.PI * r;
  return `<span class="pring" style="width:${size}px;height:${size}px" role="img" aria-label="${pct}% of this week's tickets closed"><svg width="${size}" height="${size}" aria-hidden="true"><circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="#EEF0F3" stroke-width="${stroke}" fill="none"/>
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="var(--accent)" stroke-width="${stroke}" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg><b>${pct}%</b></span>`;
};

export let pollT;
export async function queue(main) {
  const services = await api('/services');
  const st = JSON.parse(sessionStorage.getItem('qf') || '{"status":"open"}');
  const draw = async () => {
    const keep = document.activeElement?.id === 'fq' ? [$('#fq').selectionStart, true] : null,
      more = $('.mt-more')?.classList.contains('open');
    const qs = new URLSearchParams(Object.entries(st).filter(([k, v]) => v && k !== 'campus' && k !== 'dept')).toString();
    // "All my campuses": the tickets of every campus the provider works on, the counts added up (a campus chip narrows the list)
    const every = S.campusAll && S.multi,
      scope = (every ? '&campus=all' : '') + (every && st.dept ? `&dept=${encodeURIComponent(st.dept)}` : '');
    if (every && !S.depts) S.depts = await api('/depts?campus=all').catch(() => []);
    const [rows0, rep, fair, rem, mw] = await Promise.all([
        api('/tickets?' + qs + scope),
        api('/reports?days=7&for=home' + scope),
        api('/fair').catch(() => ({ me: null })),
        api('/reminders').catch(() => ({ due: [], upcoming: [] })),
        every || (S.mailOk && !S.mailOffHere) ? Promise.all([mailJs(), api('/maildesk/my-work' + (every ? '?campus=all' : ''))]).catch(() => null) : null,
      ]),
      fm = fair.me;
    // a nodal officer's mail threads sit in the same table and counts as the tickets (marked Mail); off, the Home is as before
    const rows = every && st.campus ? rows0.filter(r => r.tenant_id === st.campus) : rows0;
    const M = mw?.[0],
      mailAll = mw?.[1] || [],
      mailIn =
        M && !(every && st.dept)
          ? M.mailFilter(mailAll, st).filter(w => !(every && st.campus) || w.campus_id === st.campus)
          : [] /* mail has no department; on All, a campus chip narrows it too */,
      mc = M ? M.mailCounts(mailAll) : {};
    const c = { ...(rep.counts || {}) };
    for (const k of ['open', 'in_progress', 'hold', 'overdue']) if (mc[k]) c[k] = (c[k] || 0) + mc[k];
    const done = c.closed_period || 0,
      total = done + (c.open || 0) + (c.in_progress || 0) + (c.hold || 0),
      pct = total ? Math.round((100 * done) / total) : 0;
    const now = new Date(),
      h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(now)),
      greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    const day = o => now.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', ...o }),
      tn = tenantObj();
    const cell = (
      k,
      label,
      n,
      cap_,
    ) => `<button type="button" class="stcell ${st.status === k ? 'on' : ''}" data-s="${k}" aria-pressed="${st.status === k}"><span class="stl">${statusIcon(k)}${label}</span>
      <b class="${k === 'overdue' && n > 0 ? 'hot' : ''}">${n || 0}</b><span class="stc">${cap_}</span></button>`;
    const counts = {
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
    ].filter(([k]) => !['reopen'].includes(k) || counts[k] || st.status === k);
    main.innerHTML = `<div class="home">
      <div class="greet"><div><div class="eyebrow"><span class="d-only">${day({ weekday: 'long', day: 'numeric', month: 'long' })} · ${every ? 'All my campuses' : esc(tn?.name || '')}</span><span class="m-only">${day({ weekday: 'short', day: 'numeric', month: 'short' })} · ${every ? 'All' : esc(tn?.code || '')}</span></div>
        <h1>${greet}, ${esc(S.me.user.name.split(' ')[0])}</h1></div>
        <div class="greet-r">${fm ? `<a href="#/c/me" class="ptschip" aria-label="Fair Score ${fm.eligible ? fm.score : 'not ranked yet'}. Open my score">${I('star', 16)}<span>${fm.eligible ? `${fm.score.toFixed(0)} · #${fm.rank}` : `${fm.tickets}/${fair.cfg.min_tickets} tickets`}</span></a>` : ''}
          <a href="#/c/new" class="btn primary d-only">${I('plus', 16)}New ticket</a></div></div>
      <div class="ovr"><div class="card wk"><span class="d-only">${ringSvg(pct, 88, 8)}</span><span class="m-only">${ringSvg(pct, 64, 7)}</span><div><div class="eyebrow up">This week</div><div class="wk-l">${done} of ${total} tickets closed</div><div class="wk-s d-only">${total - done} still open this week</div></div></div>
        <div class="card stcard">${cell('open', 'Open', c.open, 'Awaiting action')}${cell('in_progress', 'In progress', c.in_progress, 'Being worked on')}${cell('hold', 'On hold', c.hold, 'Paused, clock stopped')}${cell('closed', 'Closed', c.closed_period, 'Last 7 days')}${cell('overdue', 'Overdue', c.overdue, 'Past SLA due time')}
          <a class="stcell viewrep m-only" href="#/c/reports">View reports ${I('chev', 16)}</a></div></div>
      ${quickStrip()}
      ${
        rem.due.length
          ? `<section class="card rembox" aria-labelledby="remT"><div class="chead" id="remT">${tile('alarm')}<span>Reminders due</span><span class="cnt">${rem.due.length}</span><span class="sp"></span>${rem.upcoming.length ? `<span class="muted small">${rem.upcoming.length} later</span>` : ''}</div>
        ${rem.due
          .map(
            m => `<div class="remrow due"><a href="#/c/t/${m.ticket_id}"><span class="mono">#${m.ticket_no}</span> <b>${esc(m.note)}</b><span class="psub">${esc(m.subject)} · ${shortDate(m.remind_at)}</span></a>
          <button type="button" class="btn" data-remdone="${m.id}">${I('check', 16)}Done</button></div>`,
          )
          .join('')}</section>`
          : ''
      }
      ${c.reopen_requests ? `<button type="button" class="queuebar reobar" data-s="reopen">${I('history', 20)}<span><b>${c.reopen_requests} reopen request${c.reopen_requests === 1 ? '' : 's'} waiting for you</b><span class="small">A requester says it is not fixed. Open the ticket to accept or decline; you can reply with a note first.</span></span>${I('chev', 18)}</button>` : ''}
      ${c.queued ? `<button type="button" class="queuebar" data-s="queued">${I('clock', 20)}<span><b>${c.queued} ticket${c.queued === 1 ? '' : 's'} waiting in the queue</b><span class="small">Your team's tickets for today are full. These reach you on the next working days, a day's worth at a time.</span></span>${I('chev', 18)}</button>` : ''}
      <div class="card mt"><div class="mt-h"><div class="mt-t"><h2>My tickets</h2><span class="mt-n">${rows.length} ticket${rows.length === 1 ? '' : 's'}${mailIn.length ? ` · ${mailIn.length} mail${mailIn.length === 1 ? '' : 's'}` : ''}</span>
          <button type="button" class="iconbtn m-only" id="fsvb" aria-label="Filter by service" aria-expanded="${!!more}">${I('filter', 20)}</button></div>
        <div class="mt-tools"><label class="search">${I('search', 18)}<input id="fq" type="search" aria-label="Search tickets" placeholder="Search by ID, subject or person" value="${esc(st.q || '')}"></label>
          ${every ? `<select id="fdp" aria-label="Department"><option value="">All my departments</option>${(S.depts || []).map(d => `<option value="${esc(d.key)}" ${st.dept === d.key ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>` : ''}
          <div class="mt-more ${more ? 'open' : ''}" ${every ? 'hidden' : ''}><select id="fsv" aria-label="Service"><option value="">All my services</option>${services.map(s => `<option value="${s.id}" ${st.service === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
          <a href="/api/tickets.csv?${qs}" id="csv" class="btn">${I('download', 16)}Export CSV</a></div></div></div>
        <div class="tabs mt-tabs">${tabs.map(([k, l]) => `<button class="tab ${st.status === k ? 'on' : ''}" data-s="${k}"><span>${l}</span>${counts[k] ? `<span class="cnt">${counts[k]}</span>` : ''}</button>`).join('')}</div>
        ${every ? `<div class="mt-camps" role="group" aria-label="Campus">${[['', 'All campuses', rows0.length], ...S.work.map(id => [id, S.me.tenants.find(t => t.id === id)?.code || '', rows0.filter(r => r.tenant_id === id).length])].map(([id, l, n]) => `<button type="button" class="tab ${(st.campus || '') === id ? 'on' : ''}" data-camp="${id}">${esc(l)} <span class="cnt">${n}</span></button>`).join('')}</div>` : ''}
        ${rows.length || mailIn.length ? `${ticketTable(rows, M ? M.mailRows(mailIn) : '')}<div class="tcards">${rows.map(ticketCard).join('')}${M ? M.mailCards(mailIn) : ''}</div>` : `<div class="mt-empty">${emptyState('No tickets here', 'Nothing matches this filter. Try another status or clear the search.')}</div>`}</div></div>`;
    main.querySelectorAll('.ttable tbody tr').forEach(tr => {
      tr.onclick = e => {
        if (!e.target.closest('a')) location.hash = tr.dataset.href || '#/c/t/' + tr.dataset.id;
      };
    });
    const set = (k, v) => {
      st[k] = v;
      sessionStorage.setItem('qf', JSON.stringify(st));
      draw();
    };
    main.querySelectorAll('[data-s]').forEach(b => (b.onclick = () => set('status', b.dataset.s)));
    main.querySelectorAll('[data-camp]').forEach(b => (b.onclick = () => set('campus', b.dataset.camp)));
    if ($('#fdp')) $('#fdp').onchange = e => set('dept', e.target.value);
    $('#fsv').onchange = e => set('service', e.target.value);
    main.querySelectorAll('[data-remdone]').forEach(
      b =>
        (b.onclick = async () => {
          try {
            await api(`/reminders/${b.dataset.remdone}/done`, { method: 'POST' });
            S.bell = null;
            toast('Reminder done');
            draw();
            bellDot(S.me.user.role !== 'provider');
          } catch (er) {
            toast(er.message);
          }
        }),
    );
    $('#fq').onchange = e => set('q', e.target.value);
    $('#fsvb').onclick = () => {
      const on = $('.mt-more').classList.toggle('open');
      $('#fsvb').setAttribute('aria-expanded', on);
      if (on) $('#fsv').focus();
    };
    // Export CSV: exactly the tickets of the tab, service and search in view (a search still being typed counts too), all details
    $('#csv').onpointerdown = e => e.preventDefault(); // keep focus in the search box, so the click is not lost to a redraw
    $('#csv').onclick = async e => {
      e.preventDefault();
      const f = { ...st, q: $('#fq').value.trim() };
      const r = await api('/tickets.csv?' + new URLSearchParams(Object.entries(f).filter(([, v]) => v)), { raw: true });
      if (!r.ok) return toast('Could not export. Please try again.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await r.blob());
      a.download = /filename="?([^";]+)"?/.exec(r.headers.get('content-disposition') || '')?.[1] || 'tickets.csv';
      a.click();
      toast('CSV downloaded: the tickets in this view, with all their details');
      if (f.q !== (st.q || '')) set('q', f.q);
    };
    fillStrip(main);
    if (keep) {
      $('#fq').focus();
      $('#fq').setSelectionRange(keep[0], keep[0]);
    }
  };
  await draw();
  clearInterval(pollT);
  pollT = setInterval(
    () =>
      location.hash === '#/c' && !document.hidden && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && !$('dialog[open]') && draw(),
    30000,
  ); // never while someone is typing or choosing
}

// Remind me: when (a day, a week, a month, or a date) and what about. Only the ticket's reminder is saved; its status stays.
const REMIND_OPTS = [
  ['day', 'Tomorrow'],
  ['3days', 'In 3 days'],
  ['week', 'In a week'],
  ['month', 'In a month'],
  ['at', 'Pick a date'],
];
export function remindDlg(id, done) {
  const d = dlg(
    `<h2>Remind me later</h2><p class="muted small">The ticket stays as it is. At that time you get an email and it shows on your Home.</p>
    <label>When</label><div class="whochips remwhen" role="radiogroup" aria-label="When">${REMIND_OPTS.map(([k, l], i) => `<label><input type="radio" name="in" value="${k}" ${i === 2 ? 'checked' : ''}><span class="rtb">${l}</span></label>`).join('')}</div>
    <div id="remat" hidden><label for="remdt">Date and time <small>(campus time)</small></label><input type="datetime-local" id="remdt" name="at"></div>
    <label for="remnote">What should we remind you about?</label><textarea id="remnote" name="note" required maxlength="500" rows="3" placeholder="e.g. Check the new bulb is still working"></textarea>`,
    async f => {
      const k = f.querySelector('[name=in]:checked')?.value;
      if (k === 'at' && !f.at.value) throw new Error('Pick the date and time');
      const r = await api(`/tickets/${id}/reminders`, {
        method: 'POST',
        body: { in: k === 'at' ? null : k, at: k === 'at' ? f.at.value : null, note: f.note.value },
      }); // as typed: the server reads it as campus time
      toast('Reminder set for ' + shortDate(r.remind_at));
      done();
    },
  );
  const dt = d.querySelector('#remdt');
  dt.min = toLocalInput(new Date(Date.now() + 5 * 60e3).toISOString());
  // a date typed and then hidden again is emptied: a hidden box must never stop the form from saving
  d.querySelectorAll('[name=in]').forEach(
    r =>
      (r.onchange = () => {
        const on = r.value === 'at' && r.checked;
        if (r.checked) {
          d.querySelector('#remat').hidden = !on;
          dt.required = on;
          if (!on) dt.value = '';
        }
      }),
  );
  d.querySelector('button[value=ok]').textContent = 'Set reminder';
}
// "Check before sending": the note corrected on the server, the changes, and the exact email the requester will get.
// Resolves with the text to send (corrected, original or edited), or null if the provider goes back.
export function replyPreview(id, req, t, { photos = 0 } = {}) {
  return new Promise(async resolve => {
    let r;
    try {
      r = await api(`/tickets/${id}/preview`, { method: 'POST', body: req });
    } catch (er) {
      toast(er.message);
      return resolve(null);
    }
    const d = document.createElement('dialog');
    d.className = 'sheet prev';
    const many = (r.recipients || []).length > 1; // several people reported the same problem: each of them gets this note
    const fixes = r.changes.filter(c => !['spacing', 'sentences', 'CAPITALS'].includes(c.from));
    const extra = r.changes
      .filter(c => ['spacing', 'sentences', 'CAPITALS'].includes(c.from))
      .map(c => (c.from === 'CAPITALS' ? 'capitals made normal' : c.from === 'spacing' ? 'spacing tidied' : 'capitals and full stops'));
    const ea = r.earlier,
      en = ea?.tickets.length || 0; // "Also close earlier open tickets": the people on those tickets get this note too
    d.innerHTML = `<div class="pv-h"><div><h2>Check before sending</h2><div class="muted small">This is exactly what ${many ? `the ${r.recipients.length} people who reported this ticket` : esc(t.requestor?.name || 'the requester')} will ${r.sends ? 'get by email and see on their ticket page' : 'see on their ticket page'}.</div></div><button type="button" class="msheet-x" data-x aria-label="Close">${I('x', 20)}</button></div>
      ${
        r.as_typed
          ? `<div class="pv-fix ok">${I('check', 15)} This note is too long to tidy, so it goes exactly as you typed it.</div>`
          : r.changes.length
            ? `<div class="pv-tabs" role="tablist"><button type="button" class="on" data-v="fixed">Corrected</button><button type="button" data-v="orig">My original</button></div>
        <div class="pv-fix">${I('check', 15)} <b>${fixes.length + extra.length} fix${fixes.length + extra.length === 1 ? '' : 'es'}</b>, meaning unchanged${fixes.length ? ': ' + fixes.map(c => `<del>${esc(c.from)}</del> <ins>${esc(c.to)}</ins>`).join(' · ') : ''}${extra.length ? `${fixes.length ? ' · ' : ': '}${extra.join(' · ')}` : ''}</div>`
            : `<div class="pv-fix ok">${I('check', 15)} Looks good. No corrections needed.</div>`
      }
      <label for="pvt">Your note <small>(you can still change it)</small></label><textarea id="pvt" rows="3" maxlength="5000">${esc(r.text)}</textarea>
      <div class="err" id="pverr" role="alert"></div>
      ${en ? `<div class="ntoff" id="pvalso">${I('calert', 15)} <span>This also closes ${en === 1 ? 'the earlier ticket' : `${en} earlier tickets`} <b>${esc(ea.tickets.slice(0, 6).join(', '))}${en > 6 ? ` and ${en - 6} more` : ''}</b>. ${ea.people ? `The <b>${ea.people} ${ea.people === 1 ? 'person' : 'people'}</b> who reported ${en === 1 ? 'it' : 'them'} get this same note by email` : `The people who reported ${en === 1 ? 'it' : 'them'} see this same note on their ticket page`}, so write it for everyone: no name, amount or number meant for one person.</span></div>` : ''}
      ${photos ? `<div class="muted small" id="pvph" style="margin-top:8px">📎 Your ${photos === 1 ? 'photo is' : `${photos} photos are`} added under this update, in the email and on the ticket page.</div>` : ''}
      <div class="pv-mail"><div class="pv-sub">${
        r.sends
          ? `To ${
              many
                ? `<b>${r.recipients.length} people</b> (${esc(
                    r.recipients
                      .slice(0, 3)
                      .map(x => x.name)
                      .join(', '),
                  )}${r.recipients.length > 3 ? ` and ${r.recipients.length - 3} more` : ''}), each greeted by name · `
                : `${esc(r.to)} · `
            }`
          : ''
      }<b>${esc(r.subject)}</b></div><iframe title="Email preview" sandbox=""></iframe></div>
      <div class="pv-acts"><button type="button" class="btn" data-x>Back</button><button type="button" class="btn primary" data-go>${I('send', 16)} Send update</button></div>`;
    document.body.append(d);
    d.showModal();
    let fr = d.querySelector('iframe');
    const ta = d.querySelector('#pvt'),
      show = html => {
        const nf = fr.cloneNode(false);
        nf.srcdoc = html;
        fr.replaceWith(nf);
        fr = nf;
      }; // a fresh frame each time: no step in the browser's history
    show(r.html);
    // the email is drawn again after each change; only the answer for the newest text is shown (an older one may arrive late)
    let tm,
      turn = 0;
    const refresh = () => {
      clearTimeout(tm);
      const mine = ++turn;
      tm = setTimeout(async () => {
        try {
          const x = await api(`/tickets/${id}/preview`, { method: 'POST', body: { ...req, note: ta.value || ' ', text_as_is: true } });
          if (mine === turn) show(x.html);
        } catch {
          /* keep the last one */
        }
      }, 400);
    };
    ta.oninput = () => {
      d.querySelector('#pverr').textContent = '';
      refresh();
    };
    d.querySelectorAll('[data-v]').forEach(
      b =>
        (b.onclick = () => {
          d.querySelectorAll('[data-v]').forEach(x => x.classList.toggle('on', x === b));
          ta.value = b.dataset.v === 'orig' ? r.original : r.text;
          refresh();
        }),
    );
    const done = v => {
      turn++;
      clearTimeout(tm);
      d.close();
      d.remove();
      resolve(v);
    };
    d.querySelectorAll('[data-x]').forEach(b => (b.onclick = () => done(null)));
    d.oncancel = e => {
      e.preventDefault();
      done(null);
    };
    d.querySelector('[data-go]').onclick = () => {
      const v = ta.value.trim();
      if (!v) {
        const er = d.querySelector('#pverr');
        er.textContent = 'Write a note first: the box above is empty.';
        er.scrollIntoView({ block: 'nearest' });
        ta.focus();
        return;
      }
      done(v);
    };
  });
}
// A note that goes to the requester from a small dialog (transfer, the answer to a reopen request): the same check as
// every reply. Returns what to send, or stops the dialog's save (it stays open with the text) when the provider goes back.
export async function checkedNote(id, t, to, note, more = {}) {
  const typed = String(note || '').trim();
  if (!typed) throw new Error('Write a note first');
  const p = await replyPreview(id, { to, note: typed, ...more }, t);
  if (p == null) throw new Error(''); // Back: nothing was sent
  return { note: p, approved: true, typed };
}
// Admin: the ready-made reply sentences, for the whole campus or one team (one sentence per line).
// A team uses its own list for a step; without one, its main team's; then the whole campus's; then the standard text.
export async function phraseEditor(scope = '*') {
  const [svcs, pr] = await Promise.all([api('/services'), api('/reply-phrases')]),
    saved = pr.saved || {},
    base = saved['*'] || {},
    parent = svcs.find(s => s.id === scope)?.parent_id;
  const own = k => saved[scope]?.[k],
    listFor = k => own(k) || (parent && saved[parent]?.[k]) || (scope !== '*' && base[k]) || pr.defaults[k];
  const from = k =>
    own(k)
      ? scope === '*'
        ? ''
        : 'this team’s own'
      : parent && saved[parent]?.[k]
        ? 'from its main team'
        : scope !== '*' && base[k]
          ? 'from the whole campus'
          : 'standard text';
  const first = Object.fromEntries(Object.keys(pr.steps).map(k => [k, listFor(k).join('\n')]));
  const d = dlg(
    `<h2>Ready-made reply sentences</h2><div class="muted small">One sentence per line, up to 12 per step. Spelling is tidied when you save, and you see the result. A step you leave as it is keeps following ${scope === '*' ? 'the standard text' : 'its main team or the whole campus'}; an emptied step goes back to that too.</div>
    <label>For</label><select name="scope" id="phsc"><option value="*">Whole campus</option>${svcs
      .filter(s => s.is_active)
      .map(
        s => `<option value="${s.id}" ${s.id === scope ? 'selected' : ''}>${s.parent_id ? '— ' : ''}${esc(s.name)}${saved[s.id] ? ' (own list)' : ''}</option>`,
      )
      .join('')}</select>
    ${Object.entries(pr.steps)
      .map(
        ([k, l]) =>
          `<label>${esc(l)}${from(k) ? ` <small>(${from(k)})</small>` : ''}</label><textarea name="ph_${k}" rows="4" maxlength="2600">${esc(first[k])}</textarea>`,
      )
      .join('')}
    ${scope !== '*' && saved[scope] ? '<label class="chk" style="margin-top:12px"><input type="checkbox" name="reset"> Drop this team’s own lists (it follows its main team or the whole campus again)</label>' : ''}`,
    async f => {
      // only the steps that were changed are saved: the others keep following the main team or the campus
      const changed = Object.keys(pr.steps).filter(k => f['ph_' + k].value.trim() !== first[k].trim());
      if (!changed.length && !f.reset?.checked) {
        toast('Nothing was changed');
        return;
      }
      await api('/reply-phrases', {
        method: 'PUT',
        body: { scope, reset: !!f.reset?.checked, phrases: Object.fromEntries(changed.map(k => [k, f['ph_' + k].value.split('\n')])) },
      });
      toast('Sentences saved');
      setTimeout(() => phraseEditor(scope), 0);
    },
  ); // open again: this is how they were saved
  d.style.maxWidth = '640px';
  const sel = d.querySelector('#phsc'),
    dirty = () => Object.keys(pr.steps).some(k => d.querySelector(`[name=ph_${k}]`).value.trim() !== first[k].trim());
  sel.value = scope;
  sel.onchange = e => {
    if (dirty() && !confirm('You changed sentences here and have not saved them. Leave without saving?')) {
      sel.value = scope;
      return;
    }
    d.close();
    phraseEditor(e.target.value);
  };
}
