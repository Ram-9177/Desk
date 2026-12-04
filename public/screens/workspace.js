import { campusOn, allowedTargets, PRIORITIES, fieldsOf, STATUSES, STATUS_INFO, ACTIVE, MEAL_NAMES } from '../shared.js';
import { $, esc, fmt, toast } from '../ui/base.js';
import {
  I,
  S,
  ST_VAR,
  actionSheet,
  api,
  avatar,
  cap,
  cardHeading,
  dlg,
  fmtLeft,
  formVals,
  pill,
  priorityTag,
  readFiles,
  rtBadge,
  shortDate,
  thumbs,
  tile,
  wireFiles,
} from '../ui/components.js';
import { bellDot, tenantObj } from '../ui/nav.js';
import { checkedNote, remindDlg, replyPreview, ticketStatus } from './queue.js';

export async function workspace(main, id, { admin }) {
  const [t, services] = await Promise.all([api('/tickets/' + id), api('/services')]),
    phr = await api('/reply-phrases?service=' + t.service.id).catch(() => ({ phrases: {} }));
  document.body.classList.add('on-ticket'); // phones: this page has its own app bar and bottom action bar
  const meta = e => {
    try {
      return JSON.parse(e.meta || '{}');
    } catch {
      return {};
    }
  };
  const stName = v => (STATUS_INFO[v] || [v])[0];
  const evLabel = e =>
    ({
      notice_seen: 'Read a team notice before raising',
      escalated: `Escalated to ${esc(e.to_value)}`,
      created: `Created in ${esc(e.to_value)}${meta(e).split_from ? ` · split out of #${esc(meta(e).split_from)}` : ''}`,
      transferred: `Transferred ${esc(e.from_value)} → ${esc(e.to_value)}`,
      status_changed: (m =>
        `${stName(e.from_value)} → ${stName(e.to_value)}${m.hold_reason ? ' · ' + esc(m.hold_reason) : ''}${m.points != null ? ` · ${m.points > 0 ? '+' : ''}${m.points} pts` : ''}`)(
        meta(e),
      ),
      note: 'Note',
      reopened: 'Reopened',
      reopen_requested: 'Reopen requested',
      reopen_declined: 'Reopen declined',
      landed: 'Reached the team from the daily queue',
      due_extended: `Due extended to ${fmt(e.to_value)}`,
      merged: 'Also reported (same problem, same day)',
      joined: 'Joined another ticket into this one',
      joined_into: `Joined into #${esc(e.to_value)}`,
      split_out: 'Split a student out as their own ticket',
      split_back: 'Split a student back to their own ticket',
      separated: 'Split back out of a shared ticket',
      priority_changed: `Priority ${esc(cap(e.from_value))} → ${esc(cap(e.to_value))}${meta(e).reason ? ' · ' + esc(meta(e).reason) : ''}`,
    })[e.event_type] || esc(e.event_type);
  // timeline dot: a status change takes the new status's colour; reopened = Open; priority = red; created = accent; the rest grey
  const evDot = e =>
    e.event_type === 'status_changed'
      ? `var(--st-${ST_VAR[e.to_value] || 'neutral'})`
      : e.event_type === 'reopened'
        ? 'var(--st-open)'
        : e.event_type === 'priority_changed'
          ? 'var(--st-overdue)'
          : e.event_type === 'created'
            ? 'var(--accent)'
            : e.event_type === 'reopen_requested'
              ? 'var(--st-hold)'
              : 'var(--st-neutral)';
  const targets = allowedTargets(t.status);
  const HINT = {
    same: 'Keeps the status and adds a note.',
    open: 'Reopens the ticket with a fresh target; the service providers are emailed.',
    in_progress: t.status === 'hold' ? 'Resumes work. The target moves forward by the time spent on hold.' : 'Tells the requester that work has started.',
    hold: 'Pauses the target clock. Pick a reason below; each has its own time limit, and going past it costs points.',
    closed: `The requester can reopen within ${tenantObj()?.reopen_window_days ?? 7} days. Add a proof photo if you can.`,
    rejected: 'Write the reason. The requester is told and can raise a new ticket.',
  };
  const schema = t.service.form_schema ? fieldsOf(JSON.parse(t.service.form_schema)) : [];
  const fdRaw = t.form_data || {};
  const fd = Object.entries(fdRaw)
    .filter(([k, v]) => v !== '' && v != null && !/_label$/.test(k) && k !== 'food_location')
    .map(([k, v]) => [
      schema.find(f => f.key === k)?.label || cap(k.replace(/^(loc|stu|food)_/, '').replace(/_/g, ' ')),
      k === 'food_category' ? fdRaw.food_category_label || v : k === 'meal' ? fdRaw.meal_label || MEAL_NAMES[v] || v : Array.isArray(v) ? v.join(', ') : v,
    ]);
  const live = [...ACTIVE, 'hold'].includes(t.status),
    r = t.requestor,
    shown = ticketStatus(t);
  const work = live && !t.joined_into_no; // a joined ticket is worked on the one it went into: its banner stays, the form, Join and Transfer go
  const dl = rows => rows.map(([k, v]) => `<div class="dli"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  // SLA: the tag, the big value, and how much of the window is used (by the clock, from when the ticket reached the team)
  const start = new Date(t.lands_at || t.created_at).getTime(),
    due = new Date(t.due_at).getTime(),
    used = Math.max(0, Math.min(100, Math.round((100 * (Date.now() - start)) / Math.max(1, due - start))));
  const dayOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d),
    dd = Math.round((new Date(dayOf(new Date(due))) - new Date(dayOf(new Date()))) / 864e5);
  const slaTag = !ACTIVE.includes(t.status)
    ? ''
    : t.sla_left_min < 0
      ? '<span class="tag danger">Overdue</span>'
      : t.sla_left_min <= 24 * 60
        ? `<span class="tag warn">${dd <= 0 ? 'Due today' : dd === 1 ? 'Due tomorrow' : 'Due soon'}</span>`
        : '';
  const sug = t.kind === 'suggestion';
  const slaBig = sug
    ? 'Suggestion'
    : t.queue
      ? `Queue no. ${t.queue.queue_no}`
      : ACTIVE.includes(t.status)
        ? fmtLeft(t.sla_left_min) + (t.sla_left_min < 0 ? ' late' : '')
        : t.status === 'hold'
          ? 'On hold'
          : stName(t.status);
  const slaSub = sug
    ? 'An idea from the requester: no target time, never overdue.'
    : t.queue
      ? `of ${t.queue.waiting} waiting · reaches the team on ${esc(t.queue.lands_on)}`
      : ACTIVE.includes(t.status)
        ? `${t.sla_left_min < 0 ? 'Past the SLA' : 'Working time left'} · due ${shortDate(t.due_at)}`
        : t.status === 'hold'
          ? `${esc(t.hold_label || '')} · ${t.hold_over ? 'hold limit passed' : 'resume by'} ${shortDate(t.hold_due_at)} · SLA clock paused`
          : t.closed_at
            ? shortDate(t.closed_at)
            : '';
  const slaCard = `<div class="card side sla">${`<div class="chead">${tile('clock')}<span>SLA</span><span class="sp"></span>${slaTag}</div>`}
    <div class="sla-row"><span class="sla-tile m-only">${I('clock', 20)}</span><div><div class="sla-big">${slaBig}</div><div class="sla-sub">${slaSub}</div></div></div>
    ${ACTIVE.includes(t.status) && !sug ? `<div class="pbar" role="progressbar" aria-label="Share of the SLA window used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><i style="width:${used}%;${t.sla_left_min < 0 ? 'background:var(--danger)' : ''}"></i></div>` : ''}
    ${t.escalated_name && live ? `<div class="sla-note danger">${I('calert', 15)}<span>Escalated to ${esc(t.escalated_name)} · ${shortDate(t.escalated_at)}</span></div>` : ''}
    ${sug ? '' : `<div class="sla-foot"><span>Time on hold: ${t.held_minutes ? fmtLeft(t.held_minutes) : '0m'}</span>${admin && live ? '<button type="button" class="linkbtn" id="ext">Extend due time</button>' : ''}</div>`}</div>`;
  // my reminders on this ticket: only I see them; the ticket's status does not change
  const rems = t.reminders || [];
  const remCard = `<div class="card side rem">${cardHeading('alarm', 'My reminders')}
    ${
      rems
        .map(
          m => `<div class="remrow ${m.fired_at ? 'due' : ''}"><div><b>${esc(m.note)}</b><div class="psub">${m.fired_at ? 'Due since' : 'On'} ${shortDate(m.remind_at)}</div></div>
      <button type="button" class="linkbtn" data-remdone="${m.id}">${m.fired_at ? 'Done' : 'Remove'}</button></div>`,
        )
        .join('') || '<div class="psub">Need to check on this later? Set a reminder. The ticket stays as it is.</div>'
    }
    <button type="button" class="btn remadd" data-remadd>${I('alarm', 16)}Remind me</button></div>`;
  const prev = t.requestor_history || [];
  const people = `<div class="card side">${cardHeading('user', 'Requester')}
      <div class="person">${avatar(r.name, 40, 'accent')}<div><b>${esc(r.name)}</b> ${rtBadge(r.requestor_type || 'student')}<div class="psub">${esc([r.department, r.identifier].filter(Boolean).join(' · '))}</div></div></div>
      ${r.email ? `<a class="crow" href="mailto:${esc(r.email)}">${I('mail', 15)}<span>${esc(r.email)}</span></a>` : ''}${r.phone ? `<a class="crow" href="tel:${esc(r.phone)}">${I('phone', 15)}<span>${esc(r.phone)}</span></a>` : ''}
      ${prev.length ? `<div class="sdiv"></div><div class="slabel">Previous tickets</div>${prev.map(h => `<a class="prow" href="#/c/t/${h.id}"><span class="mono">#${h.ticket_no}</span>${pill(h.status)}</a>`).join('')}` : ''}</div>
    ${
      t.requestors?.length
        ? `<div class="card side">${cardHeading('users', `Requesters (${t.requestors.filter(q => !q.detached_at).length})`)}${t.requestors
            .map(q => {
              const no = q.ticket_no || (q.is_first ? t.ticket_no : ''),
                said = q.description || (q.is_first ? t.description : '');
              return `<div class="rqrow">${no ? `<span class="mono">#${esc(no)}</span> ` : ''}<b>${esc(q.name)}</b>${q.is_first ? ' <span class="tag">First</span>' : ''}${[
                q.department,
                q.identifier,
              ]
                .filter(Boolean)
                .map(v => ' · ' + esc(v))
                .join('')}
      <div class="psub">${esc(q.contact)} · ${shortDate(q.raised_at)}</div>${said ? `<div class="rqsaid">${esc(said)}</div>` : ''}${thumbs(t.attachments.filter(a => a.event_id === (q.is_first ? t.events.find(e => e.event_type === 'created')?.id : q.event_id)))}
      ${q.detached_at ? (q.detached_to ? `<a class="small" href="#/c/t/${esc(q.detached_to)}">Split out → #${esc(no)}</a>` : '') : !q.is_first && live ? `<button type="button" class="btn sm" data-split="${esc(q.id)}">Split out</button>` : ''}</div>`;
            })
            .join('')}</div>`
        : ''
    }
    <div class="card side">${cardHeading('users', 'Assigned to')}${t.providers.map(p => `<div class="person">${avatar(p.name, 40, 'dark')}<div><b>${esc(p.name)}</b><div class="psub">Provider${p.phone ? ' · ' + esc(p.phone) : ''}</div></div></div>`).join('') || '<div class="psub">No provider is mapped to this service.</div>'}</div>
    ${
      live
        ? `<div class="card side">${cardHeading('flag', 'Priority')}<select id="pri" aria-label="Priority">${PRIORITIES.map(p => `<option value="${p}" ${p === t.priority ? 'selected' : ''}>${cap(p)}</option>`).join('')}</select>
      <div class="helper">${I('eyeoff', 14)}<span>Set by your team. The requester never sees it.</span></div></div>`
        : ''
    }`;
  const evs = t.events,
    last = evs.length - 1;
  const timeline = `<ol class="tl">${evs
    .map(
      (e, i) => `<li class="${i === last ? 'latest' : ''}"><span class="rail"><i style="background:${evDot(e)}"></i></span>
    <div class="tlc"><div class="tlt"><b>${evLabel(e)}</b>${e.is_internal ? '<span class="tag">Internal</span>' : ''}</div><div class="tlm">${shortDate(e.created_at)} · ${esc(e.actor_name || e.actor_type || '')}</div>
      ${e.body ? `<div class="bubble evtext">${esc(e.body)}</div>` : ''}${(meta(e).shared || []).map(x => `<div class="shrd">${I(x.kind === 'policy' ? 'file' : 'notice', 15)}<span><small>Shared ${x.kind === 'policy' ? 'policy' : 'notice'} · ${esc(x.team)}</small><b>${esc(x.title)}</b></span></div>`).join('')}${meta(e).original ? `<div class="typed muted small" title="Only staff see this">Typed as: “${esc(meta(e).original)}” · tidied for the requester</div>` : ''}${thumbs(t.attachments.filter(a => a.event_id === e.id))}</div></li>`,
    )
    .join('')}</ol>`;
  const details = `<div class="issue"><div class="eyebrow up ic">${tile('file', 14)}Issue</div><p>${esc(t.description || t.subject)}</p></div>
    ${t.location ? `<div class="locrow m-only">${I('pin', 16)}<div><dt>Location</dt><dd>${esc(t.location)}</dd></div></div>` : ''}
    <dl class="dlist">${t.location ? `<div class="dli dli-loc"><dt>Location</dt><dd>${esc(t.location)}</dd></div>` : ''}${dl([...fd, ['Created', fmt(t.created_at)], ['Channel', cap(String(t.channel).replace('_', ' '))], ...(t.is_internal ? [['Kind', 'Internal request']] : [])])}</dl>`;
  const updateForm = `<form id="act" class="upd" aria-labelledby="updT"${t.joined_into_no ? ' hidden' : ''}>
      <div class="upd-h"><div class="chead" id="updT">${tile('pencil')}<span>Update this ticket</span></div><button type="button" class="msheet-x m-only" id="updX" aria-label="Close">${I('x', 20)}</button></div>
      <label for="to">Status<span class="m-only"> · now ${stName(t.status)}</span></label><select name="to" id="to">${STATUSES.map(s2 => `<option value="${s2}" ${s2 === t.status ? 'selected' : ''} ${s2 !== t.status && !targets.includes(s2) ? 'disabled' : ''}>${STATUS_INFO[s2][0]}${s2 === t.status ? ' (current)' : ''}</option>`).join('')}</select>
      <div class="helper" id="tohint"></div>
      <div id="holdrow" hidden><label>Why is it on hold?</label><select name="hold_reason">${t.hold_reasons.map(x => `<option value="${x.key}">${esc(x.label)} — ${x.hours}h limit</option>`).join('')}</select></div>
      <label for="unote">Note</label><div class="phr" id="phr" aria-label="Ready-made sentences"></div><textarea name="note" id="unote" required rows="4" placeholder="What did you do, or why this change? Tap a sentence above, or type your own."></textarea>
      <div id="shrow" ${campusOn(tenantObj(), 'notices') || campusOn(tenantObj(), 'policies') ? '' : 'data-off'}><div id="shsel"></div><button type="button" class="btn soft" id="shadd">${I('file', 16)} Add ${[campusOn(tenantObj(), 'notices') && 'notice', campusOn(tenantObj(), 'policies') && 'policy'].filter(Boolean).join(' / ')}</button></div>
      ${t.location_key && t.problem_key ? `<label id="earlyrow" class="chk" hidden><input type="checkbox" name="close_earlier"> Also close earlier open tickets for the same problem and location</label>` : ''}
      <div class="upd-row"><label class="iconbtn" aria-label="Attach a photo from camera">${I('camera', 18)}<input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" class="f-act"></label>
        <label class="iconbtn" aria-label="Attach from gallery">${I('image', 18)}<input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" class="f-act"></label>
        <label class="chk"><input type="checkbox" name="is_internal"> Internal — hide from requester</label><span class="sp"></span>
        <button class="btn primary" id="go">${I('check', 16)}<span class="d-only">Update ticket</span><span class="m-only">Save update</span></button></div>
      <div class="muted f-act-n" style="font-size:12px"></div><div class="helper" id="mailhint"></div></form>`;
  const flags = `${sug ? `<span class="pill sugg">${I('idea', 12)}Suggestion</span>` : ''}${t.is_internal ? '<span class="pill">Internal</span>' : ''}${t.escalated_name && live ? '<span class="pill">Escalated</span>' : ''}${t.queue ? '<span class="pill">In queue</span>' : ''}`;
  const seg = sessionStorage.getItem('tkseg') || 'activity';
  main.innerHTML = `<div class="tkp" data-seg="${seg}">
    <div class="tk-appbar m-only"><button type="button" class="ibtn" data-back aria-label="Back to my tickets">${I('back', 22)}</button><div class="tk-abt"><b>Ticket</b><span class="mono">#${t.ticket_no}</span></div>
      <a class="ibtn" href="${esc(t.tracking_url)}" target="_blank" rel="noopener" aria-label="Requester's view">${I('eye', 20)}</a><button type="button" class="ibtn" id="tkmore" aria-label="More actions" aria-haspopup="dialog">${I('more', 20)}</button></div>
    <a href="#/c" class="backlink d-only" data-back>${I('back', 16)}Back to my tickets</a>
    <div class="tk-title"><div><div class="tk-ids"><span class="mono d-only">#${t.ticket_no}</span>${pill(shown)}${priorityTag(t.priority, true)}${flags}</div>
        <h1>${esc(t.subject)}</h1><div class="tk-sub"><span>${esc(t.service.name)}</span><span class="d-only"> · Raised via ${esc(String(t.channel).replace('_', ' '))} by</span><span class="m-only"> ·</span> <span>${esc(r.name)}</span></div></div>
      <div class="tk-acts d-only"><a class="btn" href="${esc(t.tracking_url)}" target="_blank" rel="noopener">${I('eye', 16)}Requester's view</a>${work ? `<button type="button" class="btn" id="joinbtn">${I('users', 16)}Join ticket…</button><button type="button" class="btn" id="tr">${I('swap', 16)}Transfer</button>` : ''}</div></div>
    ${t.joined_into_no ? `<div class="helper joinedto">${I('users', 14)}<span>Joined into <a href="#/c/t/${esc(t.joined_into)}">#${esc(t.joined_into_no)}</a>. Its students and updates are there now.</span></div>` : ''}
    <div class="tk-cols">
      <div class="segs m-only" role="tablist" aria-label="Ticket sections">${[
        ['activity', `Activity <span class="cnt">${evs.length}</span>`],
        ['details', 'Details'],
        ['people', 'People'],
      ]
        .map(([k, l]) => `<button type="button" role="tab" aria-selected="${seg === k}" data-seg="${k}">${l}</button>`)
        .join('')}</div>
      ${
        t.reopen_request
          ? `<section class="card reoreq"><div class="reo-h">${tile('history')}<div><b>Reopen requested</b><div class="psub">${esc(t.reopen_request.by || r.name)} · ${shortDate(t.reopen_request.at)}</div></div></div>
        ${t.reopen_request.note ? `<div class="bubble">${esc(t.reopen_request.note)}</div>` : ''}
        ${
          t.reopen_request.can_decide
            ? `<div class="psub">Reply with a note below if you need more detail first. Accepting reopens the ticket with a fresh target; the requester is emailed either way.</div>
          <div class="reo-acts"><button type="button" class="btn primary" data-reo="accept">${I('history', 16)}Accept and reopen</button><button type="button" class="btn" data-reo="decline">Decline</button></div>`
            : `<div class="psub">Waiting for ${esc(t.reopen_request.deciders.join(' or ') || 'the provider who closed it')} to accept or decline.</div>`
        }</section>`
          : ''
      }
      <div class="tk-main"><section class="card sec-details">${details}</section>
        <section class="card sec-activity"><div class="act-h">${cardHeading('history', 'Activity')}<span class="act-n">${evs.length} event${evs.length === 1 ? '' : 's'}<span class="m-only"> · Newest first</span></span></div>${timeline}${updateForm}</section></div>
      <aside class="tk-side">${slaCard}${remCard}<div class="sec-people">${people}</div></aside></div>
    <div class="tk-bar m-only">${work ? `<button type="button" class="btn" id="joinbtnm">${I('users', 16)}Join</button><button type="button" class="btn" id="trm">${I('swap', 16)}Transfer</button>` : ''}<button type="button" class="btn primary" id="updOpen"${t.joined_into_no ? ' hidden' : ''}>${I('pencil', 16)}Update ticket</button></div>
    <div class="msheet-back upd-back" hidden></div></div>`;
  wireFiles('act');
  const reload = () => workspace(main, id, { admin });
  const back = e => {
    e.preventDefault();
    history.length > 1 ? history.back() : (location.hash = '#/c');
  };
  main.querySelectorAll('[data-back]').forEach(b => (b.onclick = back));
  // phones: the three sections, and the update form as a bottom sheet
  const tkp = main.querySelector('.tkp');
  main.querySelectorAll('.segs [data-seg]').forEach(
    b =>
      (b.onclick = () => {
        tkp.dataset.seg = b.dataset.seg;
        sessionStorage.setItem('tkseg', b.dataset.seg);
        main.querySelectorAll('.segs [data-seg]').forEach(x => x.setAttribute('aria-selected', x === b));
      }),
  );
  const sheet = on => {
    $('#act').classList.toggle('open', on);
    main.querySelector('.upd-back').hidden = !on;
    if (on) $('#to').focus();
    else $('#updOpen')?.focus();
  };
  $('#updOpen').onclick = () => {
    tkp.dataset.seg = 'activity';
    sessionStorage.setItem('tkseg', 'activity');
    sheet(true);
  };
  $('#updX').onclick = () => sheet(false);
  main.querySelector('.upd-back').onclick = () => sheet(false);
  const sel = $('#to'),
    sync = () => {
      const to = sel.value,
        same = to === t.status;
      $('#holdrow').hidden = to !== 'hold';
      $('#tohint').textContent = HINT[same ? 'same' : to];
      if ($('#earlyrow')) $('#earlyrow').hidden = to !== 'closed';
      $('#shrow').hidden = $('#act').is_internal.checked || $('#shrow').hasAttribute('data-off');
      $('#mailhint').textContent = $('#act').is_internal.checked
        ? 'Saved as an internal note. The requester will not be emailed.'
        : "Before it goes out you'll see it corrected, inside the email the requester gets.";
      // ready-made sentences for this step (tap to add)
      const step = same ? 'note' : to === 'in_progress' && t.status === 'hold' ? 'open' : to,
        list = (phr.phrases || {})[step] || [];
      $('#phr').innerHTML = list.map((x, i) => `<button type="button" class="phc" data-ph="${i}">${esc(x)}</button>`).join('');
      $('#phr')
        .querySelectorAll('[data-ph]')
        .forEach(
          b =>
            (b.onclick = () => {
              const ta = $('#unote'),
                v = ta.value.trim();
              ta.value = (v ? v + (/[.!?]$/.test(v) ? ' ' : '. ') : '') + list[b.dataset.ph];
              ta.focus();
            }),
        );
    };
  sel.onchange = sync;
  $('#act').is_internal.onchange = sync;
  sync();
  // share the team's live notices / policies with the reply: picked here, listed in the email as "Please see: …" with a link
  const shared = [],
    drawShared = () => {
      $('#shsel').innerHTML = shared
        .map(
          (x, i) =>
            `<div class="shrd">${I(x.kind === 'policy' ? 'file' : 'notice', 15)}<span><small>${x.kind === 'policy' ? 'Policy' : 'Notice'} · ${esc(x.team)}</small><b>${esc(x.title)}</b></span><button type="button" class="msheet-x" data-shx="${i}" aria-label="Remove ${esc(x.title)}">${I('x', 16)}</button></div>`,
        )
        .join('');
      $('#shsel')
        .querySelectorAll('[data-shx]')
        .forEach(
          b =>
            (b.onclick = () => {
              shared.splice(+b.dataset.shx, 1);
              drawShared();
            }),
        );
    };
  $('#shadd').onclick = async () => {
    let list;
    try {
      list = await api(`/tickets/${id}/shareable`);
    } catch (er) {
      return toast(er.message);
    }
    const d = document.createElement('dialog');
    d.className = 'sheet shpick';
    d.innerHTML = `<div class="pv-h"><b>Share a notice or policy</b><button type="button" class="msheet-x" data-c aria-label="Close">${I('x', 20)}</button></div>
      <p class="muted small" style="margin:0 0 10px">It goes with your reply: the requester gets a link to it in the email and on their ticket page.</p>
      ${
        list.length
          ? list
              .map(
                x =>
                  `<button type="button" class="shopt" data-sh="${x.id}" ${shared.some(y => y.id === x.id) ? 'disabled' : ''}>${I(x.kind === 'policy' ? 'file' : 'notice', 18)}<span><small>${x.kind === 'policy' ? 'Policy' : 'Notice'} · ${esc(x.team)}${x.files ? ` · 📎 ${x.files}` : ''}</small><b>${esc(x.title)}</b></span>${shared.some(y => y.id === x.id) ? '<i class="muted small">Added</i>' : I('plus', 18)}</button>`,
              )
              .join('')
          : `<p class="muted">No live notices or policies for this team yet. Post one under More → Notices.</p>`
      }`;
    document.body.append(d);
    d.showModal();
    const close = () => {
      d.close();
      d.remove();
    };
    d.querySelector('[data-c]').onclick = close;
    d.oncancel = e2 => {
      e2.preventDefault();
      close();
    };
    d.querySelectorAll('[data-sh]').forEach(
      b =>
        (b.onclick = () => {
          if (shared.length >= 5) return toast('At most 5 in one reply');
          shared.push(list.find(x => x.id === b.dataset.sh));
          drawShared();
          close();
        }),
    );
  };
  $('#act').onsubmit = async e => {
    e.preventDefault();
    const f = e.target,
      to = f.to.value,
      note = f.note.value.trim();
    if (!note) return toast('Write a note first');
    if (to === 'hold' && !f.hold_reason.value) return toast('Pick a hold reason');
    try {
      let final = note,
        approved = false;
      const shareIds = f.is_internal.checked ? [] : shared.map(x => x.id);
      if (!f.is_internal.checked) {
        const p = await replyPreview(
          id,
          { to, note, hold_reason: f.hold_reason.value, shared: shareIds, close_earlier: to === 'closed' && !!f.close_earlier?.checked },
          t,
          { photos: [...document.querySelectorAll('.f-act')].reduce((n, i) => n + (i.files?.length || 0), 0) },
        );
        if (p == null) return;
        final = p;
        approved = true;
      }
      const body = {
        note: final,
        body: final,
        approved,
        typed: note,
        is_internal: f.is_internal.checked,
        shared: shareIds,
        files: await readFiles(document.querySelectorAll('.f-act')),
      };
      if (to === t.status) {
        await api(`/tickets/${id}/notes`, { method: 'POST', body });
        toast('Note added');
      } else {
        const res = await api(`/tickets/${id}/status`, {
          method: 'POST',
          body: { ...body, to, hold_reason: f.hold_reason.value, close_earlier: !!f.close_earlier?.checked },
        });
        toast(
          (res.points != null ? `Closed · ${res.points > 0 ? '+' : ''}${res.points} points` : `Status: ${STATUS_INFO[to][0]}`) +
            (res.closed_earlier ? ` · ${res.closed_earlier} earlier closed too` : ''),
        );
      }
      sessionStorage.setItem('tkseg', 'activity');
      reload();
    } catch (er) {
      toast(er.message);
      if (er.status === 409) reload();
    }
  };
  main.querySelectorAll('#pri').forEach(
    p =>
      (p.onchange = async e => {
        try {
          await api(`/tickets/${id}/priority`, { method: 'POST', body: { priority: e.target.value } });
          reload();
        } catch (er) {
          toast(er.message);
        }
      }),
  );
  const transfer = () =>
    dlg(
      `<h2>Transfer ticket</h2><label>To service</label><select name="service_id">${services
        .filter(s2 => s2.id !== t.service_id && s2.is_active)
        .map(s2 => `<option value="${s2.id}">${esc(s2.name)}</option>`)
        .join('')}</select>
    <label>Note</label><textarea name="note" required maxlength="5000"></textarea><div class="muted small">The requester is emailed this note too, so write it for them as well as for the new team. You see it corrected, inside their email, before it goes.</div>`,
      async f => {
        const sid = f.elements.service_id.value;
        await api(`/tickets/${id}/transfer`, {
          method: 'POST',
          body: { service_id: sid, ...(await checkedNote(id, t, 'transfer', f.elements.note.value, { service_id: sid })) },
        });
        toast('Transferred');
        location.hash = '#/c';
      },
      'Check and transfer',
    );
  const extend = () =>
    dlg(
      `<h2>Extend due time</h2><label>Hours</label><input name="hours" type="number" min="1" required><label>Reason</label><textarea name="reason" required></textarea>`,
      async f => {
        await api(`/tickets/${id}/extend`, { method: 'POST', body: formVals(f) });
        reload();
      },
    );
  main.querySelectorAll('#tr, #trm').forEach(b => (b.onclick = transfer));
  // another ticket for the same problem and room: its students move here with their own numbers; the server says why it cannot
  const join = () => {
    const d = dlg(
      `<h2>Join another ticket into this one</h2><p class="muted">Same service and room only. Its students move here and keep their own numbers; that ticket closes and points here. Each moved student is emailed.</p>
    <label>Ticket number to join</label><input name="ticket_no" required inputmode="numeric" autocomplete="off" placeholder="e.g. 0012">`,
      async f => {
        const res = await api(`/tickets/${id}/join`, { method: 'POST', body: { ticket_no: f.elements.ticket_no.value } });
        toast(`Joined #${f.elements.ticket_no.value.trim().replace(/^#/, '')}: ${res.moved} student${res.moved === 1 ? '' : 's'} moved`);
        reload();
      },
    );
    d.querySelector('[value=ok]').textContent = 'Join';
  };
  main.querySelectorAll('#joinbtn, #joinbtnm').forEach(b => (b.onclick = join));
  // not the same problem after all: the student gets a ticket of their own, keeping their number; this one counts one fewer
  main.querySelectorAll('[data-split]').forEach(
    b =>
      (b.onclick = () => {
        const q = t.requestors.find(x => x.id === b.dataset.split);
        if (!q) return;
        const d = dlg(
          `<h2>Split ${esc(q.name)} out of #${esc(t.ticket_no)}?</h2><p class="muted">Their report becomes a ticket of its own under their number #${esc(q.ticket_no || '')}, with a fresh target from now. Their photos go with it and they are emailed.</p>
      <label>Note to the student (optional)</label><textarea name="note" placeholder="Why it is a different problem"></textarea>`,
          async f => {
            const res = await api(`/tickets/${id}/requestors/${encodeURIComponent(q.id)}/split`, { method: 'POST', body: { note: f.elements.note.value } });
            toast(`Split out as #${res.ticket_no}`);
            reload();
          },
        );
        d.querySelector('[value=ok]').textContent = 'Split out';
      }),
  );
  const remind = () => remindDlg(id, reload);
  main.querySelectorAll('[data-remadd]').forEach(b => (b.onclick = remind));
  main.querySelectorAll('[data-remdone]').forEach(
    b =>
      (b.onclick = async () => {
        try {
          await api(`/reminders/${b.dataset.remdone}/done`, { method: 'POST' });
          S.bell = null;
          toast(b.textContent === 'Done' ? 'Reminder done' : 'Reminder removed');
          reload();
          bellDot(S.me.user.role !== 'provider');
        } catch (er) {
          toast(er.message);
        }
      }),
  );
  main.querySelectorAll('[data-reo]').forEach(
    b =>
      (b.onclick = () => {
        const acc = b.dataset.reo === 'accept';
        dlg(
          `<h2>${acc ? 'Accept and reopen' : 'Decline the reopen request'}</h2><p class="muted">${acc ? 'The ticket opens again with a fresh target. The requester is emailed.' : 'The ticket stays closed. The requester is emailed your note.'}</p>
      <label>Note to the requester</label><textarea name="note" required maxlength="5000" placeholder="${acc ? 'What happens next' : 'Why it stays closed'}"></textarea><div class="muted small">You see it corrected, inside their email, before it goes.</div>`,
          async f => {
            await api(`/tickets/${id}/reopen-request`, {
              method: 'POST',
              body: { decision: b.dataset.reo, ...(await checkedNote(id, t, acc ? 'reopen_accept' : 'reopen_decline', f.elements.note.value)) },
            });
            toast(acc ? 'Reopened' : 'Kept closed');
            reload();
          },
          acc ? 'Accept and reopen' : 'Decline',
        );
      }),
  );
  main.querySelectorAll('#ext').forEach(b => (b.onclick = extend));
  // phones: the three-dots menu holds the secondary actions
  $('#tkmore').onclick = () =>
    actionSheet(
      'More actions',
      [
        ['alarm', 'Remind me later', remind],
        live && ['swap', 'Transfer to another service', transfer],
        live && ['users', 'Join another ticket into this one', join],
        admin && live && ['clock', 'Extend due time', extend],
        ['eye', "Open the requester's view", () => window.open(t.tracking_url, '_blank', 'noopener')],
        ['copy', 'Copy the ticket number', () => navigator.clipboard?.writeText(t.ticket_no).then(() => toast('Number copied'))],
      ].filter(Boolean),
    );
  document.onkeydown = e => {
    if (e.ctrlKey || e.metaKey || e.altKey || !location.hash.startsWith('#/c/t/') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || $('dialog')) return;
    const m = { h: 'hold', c: 'closed', r: 'rejected' }[e.key];
    if (m && targets.includes(m)) {
      sel.value = m;
      sync();
      $('#act').note.focus();
    }
    if (e.key === 't' && live) transfer();
  };
}
