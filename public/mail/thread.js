import { H, LANES, STATUS, e, every, laneChip, pollT, sel, slaChip, statusPill } from './core.js';
import { previewDlg } from './preview.js';

/* ================= one thread ================= */
export async function thread(main, ref, me) {
  const d = await H.api('/maildesk/threads/' + encodeURIComponent(ref)),
    t = d.thread,
    can = d.can;
  // everyone who wrote in this thread (a reply-all can bring in a third person); the latest writer is picked first
  const who = [...new Set([t.requester_email.toLowerCase(), ...d.messages.filter(m => m.dir === 'in').map(m => m.from_email.toLowerCase())])];
  document.title = `${t.ref} · ONE Desk`;
  const msg = m =>
    m.dir === 'in'
      ? `<article class="card mmsg in"><div class="mm-h">${H.avatar(m.from_name || m.from_email, 32)}<div><b>${e(m.from_name || m.from_email)}</b> <span class="muted small">&lt;${e(m.from_email)}&gt;${m.cc_list.length ? ` · cc ${e(m.cc_list.join(', '))}` : ''}</span><div class="muted small">${H.shortDate(m.received_at)}${m.has_attachments && !m.files?.length ? ' · has attachments (in Outlook)' : ''}${m.ai ? ` · read by ${e(m.ai_provider)}: ${e(m.ai.summary)}` : ''}</div></div></div>
        <div class="mm-b">${e(m.body_text || '').replace(/\n/g, '<br>')}</div>
        ${
          m.files?.length
            ? `<div class="mbar mfiles">${m.files
                .map(
                  f => `<span class="mfile">${H.I('file', 14)} ${e(f.file_name)} <span class="muted small">${f.size_bytes >= 1048576 ? (f.size_bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size_bytes / 1024)) + ' KB'}</span>
          ${/^(application\/pdf|image\/)/.test(f.mime) ? `<button type="button" class="btn" data-fopen="${e(f.id)}">Open</button>` : ''}<button type="button" class="btn" data-fget="${e(f.id)}" data-fname="${e(f.file_name)}">Download</button></span>`,
                )
                .join('')}</div>`
            : ''
        }</article>`
      : `<article class="card mmsg out ${m.state}"><div class="mm-h"><span class="mchip mail">${m.origin === 'auto_ack' ? 'Auto-reply' : 'Reply'}</span><div><b>${e(m.sent_by || d.channel.display_name || d.channel.address)}</b> <span class="muted small">to ${e(m.to_list.join(', '))}${m.cc_list.length ? ` · cc ${e(m.cc_list.join(', '))}` : ''}</span>
        <div class="muted small">${{ pending_approval: 'Waiting for Confirm', queued: `Sending ${H.shortDate(m.send_after)}`, sending: 'Sending…', sent: `Sent ${H.shortDate(m.sent_at)}`, cancelled: 'Cancelled', failed: `Not sent: ${e(m.error || '')}` }[m.state]}</div></div>
        ${['queued', 'pending_approval'].includes(m.state) && can.work ? `<button type="button" class="btn" data-undo="${m.id}">${m.state === 'queued' ? 'Undo' : 'Cancel'}</button>` : ''}</div>
        <div class="mm-b">${e(m.body_text).replace(/\n/g, '<br>')}</div></article>`;
  // the page refreshes itself while a reply is going out: what is being typed (reply, copy, the person picked) stays, with the cursor
  const was =
    main.dataset.mref === ref && main.querySelector('#rf')
      ? {
          body: main.querySelector('#rb')?.value || '',
          cc: main.querySelector('#rcc')?.value || '',
          to: main.querySelector('#rto')?.value,
          focus: main.contains(document.activeElement) ? document.activeElement.id : '',
          a: document.activeElement?.selectionStart,
          z: document.activeElement?.selectionEnd,
        }
      : null;
  main.dataset.mref = ref;
  main.innerHTML = `<div class="mthread">
    <div class="card"><div class="mt-h"><div><div class="eyebrow"><span class="mono">${e(t.ref)}</span> · ${e(d.channel.address)}${d.channel.mode !== 'live' ? ' · shadow mode: nothing is sent' : ''}</div><h2 style="margin:4px 0">${e(t.subject || '(no subject)')}</h2>
        <div class="mbar">${statusPill(t.status)}${laneChip(t.lane)}${slaChip(t.sla_state, t.first_response_due_at, !!t.first_responded_at)}
          <span class="muted small">${t.owner ? `Taken by ${e(t.owner)}` : 'Not taken yet'}${t.category ? ` · ${e(t.category)}` : ''}${t.first_response_due_at && !t.first_responded_at ? ` · reply by ${H.shortDate(t.first_response_due_at)}` : ''}</span></div></div></div>
      ${
        can.work && t.status !== 'forwarded'
          ? `<div class="mbar" style="margin-top:10px">
        ${['open', 'in_progress', 'hold'].includes(t.status) && t.owner_user_id !== undefined ? `<button type="button" class="btn" id="claim">${H.I('user', 16)}Take it</button>` : ''}
        <label class="small mbar">Lane ${sel(
          'lane',
          LANES.filter(([k]) => k !== 'review'),
          t.lane === 'review' ? '' : t.lane,
          'id="lane"',
        )}</label>
        ${t.status !== 'hold' && ['open', 'in_progress'].includes(t.status) ? '<button type="button" class="btn" data-st="hold">Hold</button>' : ''}
        ${t.status === 'hold' ? '<button type="button" class="btn" data-st="in_progress">Resume</button>' : ''}
        ${['open', 'in_progress', 'hold'].includes(t.status) ? '<button type="button" class="btn" data-st="closed">Close</button><button type="button" class="btn" data-st="rejected">Reject</button>' : '<button type="button" class="btn" data-st="open">Open again</button>'}
        ${can.forward ? `<button type="button" class="btn primary" id="fwd">${H.I('swap', 16)}Forward to service${d.suggested_service ? `: ${e(d.suggested_service.name)}` : ''}</button>` : ''}</div>`
          : ''
      }
      ${d.desk ? `<div class="queuebar" style="margin-top:10px">${H.I('ticket', 20)}<span><b>Desk ticket #${e(d.desk.ticket_no)} · ${e(d.desk.service)}</b><span class="small">Status: ${e(STATUS[d.desk.status] || d.desk.status)} (from the desk, updated ${H.shortDate(d.desk.updated_at)}). The desk handles it from here.</span></span><a class="btn" href="#/c/t/${e(d.desk.id)}">Open ticket</a></div>` : ''}</div>
    ${d.messages.map(msg).join('')}
    ${
      can.reply
        ? `<form class="card" id="rf">${
            who.length > 1
              ? `<label for="rto" style="margin-top:0">Reply from ${e(d.channel.address)} to</label>${sel(
                  'to',
                  who.map(x => [x, x]),
                  who[who.length - 1],
                  'id="rto"',
                )}<label for="rb">Reply</label>`
              : `<label for="rb" style="margin-top:0">Reply from ${e(d.channel.address)} to ${e(t.requester_email)}</label>`
          }
      ${d.templates.length ? sel('tpl', [['', 'Quick answer…'], ...d.templates.map(x => [x.id, x.name])], '', 'id="tpl" aria-label="Quick answer"') : ''}
      <textarea id="rb" name="body" rows="7" required maxlength="20000" placeholder="Write the reply. The mailbox signature is added below it."></textarea>
      <label for="rcc">Copy (cc) <small>(optional, comma-separated)</small></label><input id="rcc" name="cc" placeholder="name@smru.edu.in">
      <p class="mbar"><button class="btn primary" value="preview">${H.I('eye', 16)}Preview and send</button>${d.ai?.draft ? `<button type="button" class="btn" id="aidraft">${H.I('idea', 16)}Suggest a reply</button>` : ''}</p>
      <p class="muted small">You see exactly what goes out (with a spelling check) before it is sent, then have 10 seconds to undo.${d.ai && !d.ai.draft && d.ai.why ? ` AI drafts are off: ${e(d.ai.why)}.` : ''}</p></form>`
        : ''
    }
    <section class="card"><div class="chead">${H.I('pencil', 16)}<span>Internal notes</span><span class="muted small">never mailed</span></div>
      ${d.notes.map(n => `<div class="mnote"><b>${e(n.author || 'ONE Desk')}</b> <span class="muted small">${H.shortDate(n.created_at)}</span><div>${e(n.body).replace(/\n/g, '<br>')}</div></div>`).join('') || '<p class="muted small">No notes yet.</p>'}
      ${can.work ? '<form id="nf" class="mbar"><input name="body" required maxlength="4000" placeholder="Add a note for the team" aria-label="Note"><button class="btn">Add</button></form>' : ''}</section>
    ${d.others.length ? `<section class="card"><div class="chead">${H.I('history', 16)}<span>Earlier mail from this sender</span></div>${d.others.map(o => `<p><a href="#/c/mail/t/${e(o.ref)}"><span class="mono">${e(o.ref)}</span> ${e(o.subject || '(no subject)')}</a> <span class="muted small">${e(STATUS[o.status] || o.status)} · ${H.shortDate(o.created_at)}</span></p>`).join('')}</section>` : ''}</div>`;
  const redraw = () => thread(main, ref, me);
  const act = async (fn, okMsg) => {
    try {
      await fn();
      if (okMsg) H.toast(okMsg);
      redraw();
    } catch (er) {
      H.toast(er.message);
    }
  };
  main
    .querySelectorAll('[data-undo]')
    .forEach(b => (b.onclick = () => act(() => H.api(`/maildesk/outbound/${b.dataset.undo}/cancel`, { method: 'POST' }), 'Not sent')));
  main.querySelector('#claim')?.addEventListener('click', () =>
    act(async () => {
      try {
        await H.api(`/maildesk/threads/${ref}/claim`, { method: 'POST' });
      } catch (er) {
        if (/already on this mail/.test(er.message) && confirm(`${er.message}. Take it over?`))
          await H.api(`/maildesk/threads/${ref}/claim`, { method: 'POST', body: { take: true } });
        else throw er;
      }
    }, 'It is yours'),
  );
  main
    .querySelector('#lane')
    ?.addEventListener('change', ev => act(() => H.api(`/maildesk/threads/${ref}/lane`, { method: 'POST', body: { lane: ev.target.value } }), 'Lane changed'));
  main.querySelectorAll('[data-st]').forEach(
    b =>
      (b.onclick = () => {
        const s = b.dataset.st;
        if (['hold', 'rejected'].includes(s)) {
          H.dlg(
            `<h2>${s === 'hold' ? 'Put on hold' : 'Reject'}</h2><label>Why? <small>(an internal note)</small></label><textarea name="note" rows="3" ${s === 'rejected' ? 'required' : ''} maxlength="2000"></textarea>`,
            async f => {
              await H.api(`/maildesk/threads/${ref}/status`, { method: 'POST', body: { status: s, note: f.note.value } });
              H.toast(STATUS[s]);
              redraw();
            },
          );
          return;
        }
        act(() => H.api(`/maildesk/threads/${ref}/status`, { method: 'POST', body: { status: s } }), STATUS[s]);
      }),
  );
  const tpl = main.querySelector('#tpl');
  if (tpl)
    tpl.onchange = () => {
      const x = d.templates.find(y => y.id === tpl.value);
      if (x) {
        const rb = main.querySelector('#rb');
        rb.value =
          (rb.value ? rb.value + '\n\n' : '') +
          x.body
            .replace(/\{\{\s*first_name\s*\}\}/g, (t.requester_name || '').split(/\s+/)[0] || 'Sir/Madam')
            .replace(/\{\{\s*ref\s*\}\}/g, t.ref)
            .replace(/\{\{\s*\w+\s*\}\}/g, '');
      }
      tpl.value = '';
    };
  const rf = main.querySelector('#rf');
  if (rf)
    rf.onsubmit = ev => {
      ev.preventDefault();
      previewDlg(ref, rf, d, redraw);
    };
  if (was && rf) {
    if (was.body) rf.body.value = was.body;
    if (was.cc) rf.cc.value = was.cc;
    if (was.to && rf.to && [...rf.to.options].some(o => o.value === was.to)) rf.to.value = was.to;
    const f = was.focus && document.getElementById(was.focus);
    if (f) {
      f.focus({ preventScroll: true });
      try {
        if (was.a != null) f.setSelectionRange(was.a, was.z);
      } catch {
        /* not a text box */
      }
    }
  }
  main.querySelector('#aidraft')?.addEventListener('click', async ev => {
    const b = ev.currentTarget,
      rb = rf.body;
    if (rb.value.trim() && !confirm('Replace what you wrote with a suggested reply?')) return;
    b.disabled = true;
    b.textContent = 'Writing…';
    try {
      const r = await H.api(`/maildesk/threads/${ref}/draft`, { method: 'POST' });
      rb.value = r.text;
      rb.focus();
      H.toast(r.missing?.length ? `Draft ready. Fill in: ${r.missing.join(', ')}` : 'Draft ready: read it and change what is needed');
    } catch (er) {
      H.toast(er.message);
    } finally {
      b.disabled = false;
      b.innerHTML = `${H.I('idea', 16)}Suggest a reply`;
    }
  });
  const nf = main.querySelector('#nf');
  if (nf)
    nf.onsubmit = ev => {
      ev.preventDefault();
      act(() => H.api(`/maildesk/threads/${ref}/notes`, { method: 'POST', body: { body: nf.body.value } }), 'Note added');
    };
  main.querySelector('#fwd')?.addEventListener('click', () => forwardDlg(d, ref));
  // a kept attachment: fetched through ONE Desk (signed in), opened in a new tab or saved
  const fileBlob = async (id, dl) => {
    const r = await H.api(`/maildesk/threads/${ref}/files/${id}${dl ? '?download=1' : ''}`, { raw: true });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || 'Could not open the file');
    return URL.createObjectURL(await r.blob());
  };
  main.querySelectorAll('[data-fopen]').forEach(
    b =>
      (b.onclick = async () => {
        const w = window.open('', '_blank');
        try {
          const u = await fileBlob(b.dataset.fopen);
          if (w) w.location = u;
          else location.href = u;
        } catch (er) {
          w?.close();
          H.toast(er.message);
        }
      }),
  );
  main.querySelectorAll('[data-fget]').forEach(
    b =>
      (b.onclick = async () => {
        try {
          const a = document.createElement('a');
          a.href = await fileBlob(b.dataset.fget, true);
          a.download = b.dataset.fname;
          a.click();
        } catch (er) {
          H.toast(er.message);
        }
      }),
  );
  if (d.messages.some(m => m.state === 'queued' || m.state === 'sending')) every(4000, redraw, location.hash.split('?')[0]);
  else clearInterval(pollT);
}
export function undoToast(id, after0) {
  const here = location.hash.split('?')[0],
    after = () => (location.hash.split('?')[0] === here ? after0() : null); // left the thread: nothing is redrawn
  const el = document.createElement('div');
  el.className = 'mundo';
  el.setAttribute('role', 'status');
  let n = 10;
  const paint = () => {
    el.innerHTML = `<span>Sending in ${n} s</span><button type="button" class="btn">Undo</button>`;
    el.querySelector('button').onclick = async () => {
      try {
        await H.api(`/maildesk/outbound/${id}/cancel`, { method: 'POST' });
        H.toast('Not sent');
      } catch (er) {
        H.toast(er.message);
      }
      el.remove();
      clearInterval(tm);
      after();
    };
  };
  paint();
  document.body.append(el);
  const tm = setInterval(() => {
    if (--n <= 0) {
      clearInterval(tm);
      el.remove();
      settle(0);
    } else paint();
  }, 1000);
  // the reply leaves a moment after the countdown: the thread is shown again once it has really gone (Sent, or why not),
  // without losing anything typed meanwhile in the reply box
  const ref = decodeURIComponent(here.split('/').pop());
  const show = async () => {
    const rb = document.querySelector('#rb')?.value,
      cc = document.querySelector('#rcc')?.value;
    await after();
    if (rb) {
      const r2 = document.querySelector('#rb');
      if (r2 && !r2.value) r2.value = rb;
    }
    if (cc) {
      const c2 = document.querySelector('#rcc');
      if (c2 && !c2.value) c2.value = cc;
    }
  };
  async function settle(k) {
    if (location.hash.split('?')[0] !== here) return;
    let m = null;
    try {
      m = (await H.api('/maildesk/threads/' + encodeURIComponent(ref))).messages.find(x => x.id === id);
    } catch {
      /* shown on the next look */
    }
    if (!m || !['queued', 'sending'].includes(m.state) || k >= 15) {
      await show();
      if (m?.state === 'sent') H.toast('Reply sent');
      else if (m?.state === 'failed') H.toast('Not sent: ' + (m.error || 'see the mail'));
      return;
    }
    setTimeout(() => settle(k + 1), 2000);
  }
}
// Forward to service: the desk's own ticket form (the service's questions), filled from the mail; the desk makes the ticket
async function forwardDlg(d, ref) {
  const services = (await H.api('/services')).filter(s => s.is_active),
    t = d.thread,
    first = d.messages.find(m => m.dir === 'in');
  if (!services.length) return H.toast('This campus has no services yet');
  const pick = d.suggested_service?.id || d.channel.default_service_id || services[0].id;
  const dl = H.dlg(
    `<h2>Forward to a service</h2><p class="muted small">This makes a normal desk ticket for ${e(t.requester_email)}. The desk sends its usual mails and the service handles it from there. This mail leaves the mail list.</p>
    <label>Service</label>${sel(
      'service_id',
      services.map(s => [s.id, s.name]),
      pick,
      'id="fsvc"',
    )}
    <label>Name</label><input name="name" value="${e(t.requester_name || '')}" required maxlength="120">
    <label>Subject</label><input name="subject" value="${e(t.subject || '')}" required maxlength="200">
    <div id="floc"><label>Location</label><input name="location" maxlength="200"></div><div id="ftf"></div><div id="fcf"></div>
    <label>Description</label><textarea name="description" rows="5" maxlength="8000">${e(first?.body_text || '')}</textarea>
    ${d.messages.some(m => m.files?.length) ? '<label class="small"><input type="checkbox" name="attach_files" checked> Send the mail\'s photos and PDFs with the ticket (the desk takes up to 4, 5 MB each)</label>' : ''}`,
    async f => {
      const svc = services.find(s => s.id === f.service_id.value),
        fd = H.collectForm(f, svc);
      const r = await H.api(`/maildesk/threads/${ref}/forward`, {
        method: 'POST',
        body: {
          service_id: svc.id,
          name: f.name.value,
          subject: f.subject.value,
          location: f.location.value || undefined,
          description: f.description.value,
          form_data: fd,
          attach_files: !!f.attach_files?.checked,
        },
      });
      H.toast(
        `Desk ticket #${r.ticket_no} made${r.files ? ` with ${r.files} file${r.files === 1 ? '' : 's'}` : ''}${r.files_skipped?.length ? ` (not sent: ${r.files_skipped.join(', ')})` : ''}`,
      );
      location.hash = '#/c/t/' + r.ticket_id;
    },
  );
  dl.querySelector('button[value=ok]').textContent = 'Forward';
  const draw = () => {
    const svc = services.find(s => s.id === dl.querySelector('#fsvc').value),
      gen = H.isGeneral(svc.form_schema || {});
    dl.querySelector('#ftf').innerHTML = H.typeFields(svc);
    dl.querySelector('#fcf').innerHTML = H.customFields(svc);
    dl.querySelector('#floc').style.display = gen ? '' : 'none';
    dl.querySelector('[name=location]').required = gen;
  };
  draw();
  dl.querySelector('#fsvc').onchange = draw;
}
