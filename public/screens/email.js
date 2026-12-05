import { canUse } from '../shared.js';
import { $, esc, fmt, toast } from '../ui/base.js';
import { BLOCK_FIELDS, I, S, api } from '../ui/components.js';
import { phraseEditor } from './phrases.js';

// ================= EMAIL (Power Automate) =================
const MAIL_STATUS = { sent: 's-open', failed: 's-rejected', queued: 's-hold', skipped: 's-closed', logged: 's-closed' };
const copyBox = (text, label = 'Copy') =>
  `<div class="codebox"><pre>${esc(text)}</pre><button type="button" class="btn soft" data-copy="${esc(text)}">${I('copy', 15)} ${label}</button></div>`;
const wireCopy = root =>
  root.querySelectorAll('[data-copy]').forEach(b => (b.onclick = () => navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'))));

// Every email button opens the public address. Warn when that can't work from people's inboxes, with a one-click fix.
const baseWarn = base => {
  const local = u => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u || ''),
    here = location.origin + location.pathname.replace(/\/(index\.html)?$/, '');
  let origin = '';
  try {
    origin = new URL(base).origin;
  } catch {
    /* not a full address */
  }
  const msg = local(base)
    ? `"View your ticket", "Open the ticket" and "Sign in" buttons open ${esc(base)}, which only works on this computer. Set the public address to your live site, e.g. https://stmarys-desk.supercxo.ai.`
    : !local(here) && origin !== location.origin
      ? `Email buttons open ${esc(base || '(not set)')}, but ONE Desk is open here at ${esc(here)}. If this is the live site, use this address so the buttons work from Gmail and Outlook.`
      : '';
  return msg
    ? `<div class="limitbox">${I('alert', 22)}<div><b>${local(base) ? 'Email buttons point to this computer' : 'Email buttons may open the wrong address'}</b><div>${msg}</div>` +
        `${local(here) ? '' : `<button type="button" class="btn soft" id="usehere" data-here="${esc(here)}" style="margin-top:8px">Use ${esc(here)}</button>`}</div></div>`
    : '';
};
export async function emailPage(main, { sa }) {
  const tabs = sa
    ? [
        ['connect', 'Connection'],
        ['events', 'Emails sent'],
        ['log', 'Delivery log'],
        ['guide', 'Setup guide'],
      ]
    : [['log', 'Delivery log'], ...(canUse(S.me.user, 'services') ? [['phr', 'Reply sentences']] : [])];
  let tab = sessionStorage.getItem('et');
  if (!tabs.some(t => t[0] === tab)) tab = tabs[0][0];
  main.innerHTML = `<div class="tabs" data-subnav>${tabs.map(([k, l]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('')}</div><div id="etab">Loading…</div>`;
  main.querySelectorAll('[data-tab]').forEach(
    b =>
      (b.onclick = () => {
        sessionStorage.setItem('et', b.dataset.tab);
        emailPage(main, { sa });
      }),
  );
  const box = $('#etab');
  const mailPhrases = async b => {
    b.innerHTML = `<div class="card brief-now"><div><b>Ready-made reply sentences</b><div class="muted small">Sentences your providers tap to answer in good English, for each step (work started, on hold, closed…). Set them for the whole campus, or differently for one team.</div></div>
    <button type="button" class="btn" id="phrEdit">${I('pencil', 16)} Edit sentences</button></div>`;
    $('#phrEdit').onclick = () => phraseEditor();
  };
  try {
    await { connect: mailConnect, events: mailEvents, log: mailLog, guide: mailGuide, phr: mailPhrases }[tab](box, () => emailPage(main, { sa }), sa);
  } catch (e) {
    box.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

async function mailConnect(box, reload) {
  const c = await api('/mail/config'),
    st = c.stats || {};
  const [label, cls, sub] = !c.url
    ? ['Not connected', 's-closed', 'Emails are only printed in the server log until a flow is connected.']
    : !c.sending
      ? ['Paused', 's-hold', 'Connected, but sending is paused: emails are logged, not sent.']
      : ['Connected', 's-open', c.last_ok_at ? `Last email delivered ${fmt(c.last_ok_at)}` : 'No email delivered yet. Send a test below.'];
  box.innerHTML = `<div class="card progress" style="justify-content:space-between;flex-wrap:wrap"><div style="display:flex;gap:14px;align-items:center"><span class="chip c0">${I('mail', 22)}</span>
      <div><b>Power Automate</b> <span class="pill ${cls}">${label}</span><div class="muted small">${sub}</div></div></div>
      <div class="row" style="flex:0 1 auto;gap:18px">${['sent', 'failed', 'queued', 'skipped'].map(k => `<div style="min-width:0"><b style="font-size:20px">${st[k] || 0}</b><div class="muted small" style="text-transform:capitalize">${k} (7d)</div></div>`).join('')}</div></div>
    <div class="two"><form id="cf" class="card" style="margin:0">
      <b>Connection</b><div class="muted small">Paste the values from your flow. See the Setup guide tab for building it.</div>
      <label>Flow URL <small>(the trigger's HTTP URL)</small></label><textarea name="url" rows="3" class="mono" style="font-size:12px;min-height:76px" placeholder="https://…">${esc(c.url)}</textarea>
      <label>Secret key <small>(must match the flow's Condition step)</small></label>
      <div class="row" style="gap:8px"><input name="key" class="mono" style="flex:3" autocomplete="off" placeholder="${c.has_key ? `Saved (${esc(c.key_masked)}). Leave empty to keep it` : 'Generate or paste a key'}">
        <button type="button" class="btn soft" id="gen" style="flex:0 0 auto">Generate</button>${c.has_key ? '<button type="button" class="btn soft" id="cpk" style="flex:0 0 auto">' + I('copy', 15) + ' Copy saved key</button>' : ''}</div>
      <div id="keynote" class="muted small"></div>
      ${baseWarn(c.base)}
      <label>Public address of ONE Desk <small>(links inside emails)</small></label><input name="base" value="${esc(c.base)}" placeholder="https://stmarys-desk.supercxo.ai">
      <label class="switch" style="margin-top:14px"><input type="checkbox" name="sending" ${c.sending ? 'checked' : ''}> Send emails <span class="muted small">(untick to pause; emails are then only logged)</span></label>
      <div class="err" id="cerr"></div><p style="margin-bottom:0"><button class="btn primary big">Save connection</button></p></form>
    <div class="card" style="margin:0"><b>Send a test email</b><div class="muted small">Uses the values in the form, even before you save. Try a Gmail, a Yahoo and an Outlook address, and tap both buttons in it: each should open ONE Desk.</div>
      <label>Send to</label><div class="row" style="gap:8px"><input id="tto" type="email" placeholder="yourname@gmail.com" value="${esc(S.me.user.email)}" style="flex:3">
      <button type="button" class="btn primary" id="tsend" style="flex:0 0 auto">${I('send', 16)} Send test</button></div><div id="tres"></div>
      <div class="muted small" style="margin-top:16px">Sender: whichever mailbox the flow's "Send an email from a shared mailbox" step uses (Digital Services).</div></div></div>`;
  const f = $('#cf');
  if ($('#usehere'))
    $('#usehere').onclick = e => {
      f.base.value = e.currentTarget.dataset.here;
      toast('Address filled in. Save the connection to keep it.');
    };
  $('#gen').onclick = () => {
    const k = [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
    f.key.value = k;
    $('#keynote').innerHTML = `New key. Copy it into the flow's Condition step, then save here.${copyBox(k)}`;
    wireCopy($('#keynote'));
  };
  if ($('#cpk'))
    $('#cpk').onclick = async () => {
      const { key } = await api('/mail/key');
      await navigator.clipboard.writeText(key);
      toast("Saved key copied. Paste it in the flow's Condition");
    };
  f.onsubmit = async e => {
    e.preventDefault();
    $('#cerr').textContent = '';
    try {
      await api('/mail/config', { method: 'PUT', body: { url: f.url.value, key: f.key.value || undefined, base: f.base.value, sending: f.sending.checked } });
      toast('Connection saved');
      reload();
    } catch (er) {
      $('#cerr').textContent = er.message;
    }
  };
  $('#tsend').onclick = async () => {
    const b = $('#tsend');
    b.disabled = true;
    $('#tres').innerHTML = '<p class="muted small">Sending…</p>';
    try {
      const r = await api('/mail/test', { method: 'POST', body: { to: $('#tto').value, url: f.url.value, key: f.key.value } });
      $('#tres').innerHTML =
        `<div class="slabox ${r.ok ? '' : 'late'}" style="${r.ok ? 'background:var(--ok-2);color:var(--ok)' : ''}">${I(r.ok ? 'check' : 'alert', 20)}
        <div><b>${r.ok ? 'Sent to Power Automate' : 'Not sent'}${r.status ? ` · HTTP ${r.status}` : ''}${r.ms ? ` · ${r.ms} ms` : ''}</b><div class="small">${esc(r.hint)}${r.ok ? ' Check the inbox, and the spam folder.' : ''}</div></div></div>`;
    } catch (er) {
      $('#tres').innerHTML = `<p class="err">${esc(er.message)}</p>`;
    }
    b.disabled = false;
  };
}

// The morning brief card (super admins: Emails sent tab · campus admins: above their delivery log) and its "send now" button.
const briefCard =
  () => `<div class="card brief-now"><div><b>Morning brief</b><div class="muted small">Every working day at 08:30 campus time: campus admins get the whole campus (counts and every open ticket, by team); each service provider gets only their own team's open tickets.</div></div>
  <button type="button" class="btn" id="briefNow">${I('send', 16)} Send this campus's brief now</button></div>`;
const wireBrief = () => {
  const b = $('#briefNow');
  if (!b) return;
  b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api('/digest/send', { method: 'POST' }),
        n = x => `${x} email${x === 1 ? '' : 's'}`;
      toast(
        !r.written
          ? 'Nothing to send: this campus has no campus admin or team member to send the brief to.'
          : !r.sent
            ? `${n(r.written)} written to the delivery log, none sent: the morning brief emails are switched off (Email page → Emails sent).`
            : !r.live
              ? `${n(r.sent)} written to the delivery log, not sent yet: no email flow is connected, or sending is paused.`
              : `Morning brief on its way: ${n(r.sent)}. See the delivery log.`,
        6000,
      );
    } catch (er) {
      toast(er.message);
    }
    b.disabled = false;
  };
};
async function mailEvents(box) {
  const c = await api('/mail/config');
  box.innerHTML = `<p class="muted small">Every step that sends an email. Each one has its own template: click <b>Edit template</b> to change the subject and message.
    Switch one off and it is recorded as "skipped" in the delivery log instead of being sent.</p>
    ${briefCard()}
    <form class="card brandf" id="brandF"><b>Brand lines in every email</b><div class="muted small">The header line goes in every email. The ONE strip and the welcome message go in emails to requesters (students, staff, parents…). Leave a box empty to hide that line.</div>
      <label for="b_strap">Header line</label><input id="b_strap" name="brand_strap" maxlength="400" value="${esc(c.brand?.brand_strap ?? '')}">
      <label for="b_one">ONE strip <small>(under the header)</small></label><textarea id="b_one" name="brand_one" rows="2" maxlength="400">${esc(c.brand?.brand_one ?? '')}</textarea>
      <label for="b_wel">Welcome message <small>(at the bottom)</small></label><textarea id="b_wel" name="brand_welcome" rows="3" maxlength="400">${esc(c.brand?.brand_welcome ?? '')}</textarea>
      <div class="row" style="gap:8px;margin-top:10px"><button class="btn primary" style="flex:0 0 auto">Save brand lines</button><button type="button" class="btn" id="brandDef" style="flex:0 0 auto">Use the standard text</button></div></form>
    <div class="card brief-now"><div><b>Ready-made reply sentences</b><div class="muted small">Sentences providers tap to answer in good English, for each step (work started, on hold, closed…). Set them for the whole campus, or differently for one team.</div></div>
      <button type="button" class="btn" id="phrEdit">${I('pencil', 16)} Edit sentences</button></div>
    <div class="tlist">${c.events
      .map(
        e => `<div class="trow" style="cursor:default"><label class="switch" title="Send this email"><input type="checkbox" data-ev="${e.key}" ${e.on ? 'checked' : ''}></label>
      <div class="tm"><b>${esc(e.label)} ${e.custom ? '<span class="pill p-int">Customised</span>' : ''}</b>
        <div class="sub"><span class="pill c4">${esc(e.who)}</span><span>${esc(e.when)}</span></div><div class="sub mono" style="margin-top:2px">${esc(e.subject)}</div></div>
      <div class="uact"><button class="btn soft" data-ed="${e.key}">Edit template</button><button class="btn" data-pv="${e.key}">Preview</button></div></div>`,
      )
      .join('')}</div>`;
  box.querySelectorAll('[data-ev]').forEach(
    i =>
      (i.onchange = async () => {
        try {
          await api('/mail/config', { method: 'PUT', body: { events: { [i.dataset.ev]: i.checked } } });
          toast(i.checked ? 'Email switched on' : 'Email switched off');
        } catch (er) {
          i.checked = !i.checked;
          toast(er.message);
        }
      }),
  );
  box.querySelectorAll('[data-pv]').forEach(
    b =>
      (b.onclick = async () => {
        const r = await api('/mail/preview', { method: 'POST', body: { key: b.dataset.pv } });
        const d = document.createElement('dialog');
        d.style.maxWidth = '640px';
        d.innerHTML = `<form method="dialog"><h2>${esc(c.events.find(e => e.key === b.dataset.pv).label)}</h2><div class="muted small">Subject</div><b>${esc(r.subject)}</b>
      <iframe style="width:100%;height:440px;border:1px solid var(--line);border-radius:12px;margin-top:10px"></iframe><p class="row"><button class="btn primary" value="ok">Close</button></p></form>`;
        document.body.append(d);
        d.querySelector('iframe').srcdoc = r.html;
        d.showModal();
        d.onclose = () => d.remove();
      }),
  );
  if ($('#phrEdit')) $('#phrEdit').onclick = () => phraseEditor();
  if ($('#brandF')) {
    const bf = $('#brandF');
    bf.onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/mail/config', {
          method: 'PUT',
          body: { brand: { brand_strap: bf.brand_strap.value, brand_one: bf.brand_one.value, brand_welcome: bf.brand_welcome.value } },
        });
        toast('Brand lines saved. Every new email uses them.');
      } catch (er) {
        toast(er.message);
      }
    };
    $('#brandDef').onclick = () => {
      const d = c.brand_defaults || {};
      bf.brand_strap.value = d.brand_strap || '';
      bf.brand_one.value = d.brand_one || '';
      bf.brand_welcome.value = d.brand_welcome || '';
      toast('Standard text filled in. Save to use it.');
    };
  }
  wireBrief();
  box.querySelectorAll('[data-ed]').forEach(
    b =>
      (b.onclick = () =>
        templateEditor(
          c,
          c.events.find(e => e.key === b.dataset.ed),
          () => mailEvents(box),
        )),
  );
}

// Edit one step's email: fields to insert, live preview with sample values, reset to default.
function templateEditor(c, e, done) {
  const links = e.vars.filter(v => v.endsWith('_link'));
  const d = document.createElement('dialog');
  d.style.maxWidth = '1080px';
  d.innerHTML = `<form method="dialog" id="tf"><h2>${esc(e.label)} <span class="muted small" style="font-weight:400">→ ${esc(e.who)}</span></h2>
    <div class="two" style="align-items:start"><div>
      <label style="margin-top:0">Subject</label><input name="subject" value="${esc(e.subject)}" class="mono" style="font-size:13.5px">
      <label>Message</label><textarea name="body" class="mono" style="min-height:260px;font-size:13px;line-height:1.6">${esc(e.body)}</textarea>
      <div class="muted small" style="margin:10px 0 6px">Click to insert at the cursor:</div>
      <div class="chips">${e.vars
        .filter(v => !BLOCK_FIELDS.includes(v))
        .map(v => `<button type="button" class="chip-btn" data-ins="{{${v}}}" title="${esc(c.vars[v] || '')}">${v}</button>`)
        .join('')}</div>
      ${
        e.vars.some(v => BLOCK_FIELDS.includes(v))
          ? `<div class="muted small" style="margin:10px 0 6px">Designed sections (put each on its own line):</div><div class="chips">${BLOCK_FIELDS.filter(v =>
              e.vars.includes(v),
            )
              .map(
                v =>
                  `<button type="button" class="chip-btn blk" data-ins="\n{{${v}}}\n" title="${esc(c.vars[v] || '')}">▦ ${{ progress: 'Progress tracker', ticket_details: 'Ticket details', timeline: 'Latest updates', guide: 'Guide link' }[v]}</button>`,
              )
              .join('')}</div>`
          : ''
      }
      <div class="chips" style="margin-top:8px">${links.length ? `<button type="button" class="chip-btn alt" data-ins="[[Button text|{{${links[0]}}}]]">+ Button</button>` : ''}<button type="button" class="chip-btn alt" data-ins="**bold text**">+ Bold</button></div>
      <div class="muted small" style="margin-top:10px;line-height:1.6"><b>Tips:</b> <code>{{field}}</code> is replaced with the real value · a line whose fields are all empty is left out ·
        <code>[[Text|{{${links[0] || 'login_link'}}}]]</code> on its own line becomes a button · <code>**text**</code> is bold · start the subject with <code>[{{ticket_no}}]</code> so replies thread by ticket.</div>
      <div class="err" id="terr"></div></div>
    <div><div class="muted small">Preview with sample values</div><div id="tsub" style="font-weight:600;margin:4px 0 8px"></div>
      <iframe id="tpv" style="width:100%;height:470px;border:1px solid var(--line);border-radius:12px;background:#f3f4fb"></iframe></div></div>
    <p class="row" style="justify-content:space-between"><span>${e.custom ? '<button type="button" class="btn danger" id="trs">Reset to default</button>' : ''}</span>
      <span class="row" style="flex:0 0 auto"><button type="button" class="btn" id="tcx">Cancel</button><button type="button" class="btn primary" id="tsv">Save template</button></span></p></form>`;
  document.body.append(d);
  d.showModal();
  d.onclose = () => d.remove();
  const f = d.querySelector('#tf');
  let last = f.body,
    timer;
  f.onsubmit = ev => ev.preventDefault();
  d.querySelector('#tcx').onclick = () => d.close(); // Enter in the subject box must not close the editor and lose the text
  const preview = async () => {
    try {
      const r = await api('/mail/preview', { method: 'POST', body: { key: e.key, subject: f.subject.value, body: f.body.value } });
      d.querySelector('#tsub').textContent = r.subject;
      d.querySelector('#tpv').srcdoc = r.html;
      d.querySelector('#terr').textContent = r.unknown.length ? `Not available in this email: ${r.unknown.map(n => `{{${n}}}`).join(', ')}` : '';
    } catch (er) {
      d.querySelector('#terr').textContent = er.message;
    }
  };
  [f.subject, f.body].forEach(el => {
    el.onfocus = () => (last = el);
    el.oninput = () => {
      clearTimeout(timer);
      timer = setTimeout(preview, 300);
    };
  });
  d.querySelectorAll('[data-ins]').forEach(
    b =>
      (b.onclick = () => {
        const el = last,
          t = b.dataset.ins,
          a = el.selectionStart ?? el.value.length,
          z = el.selectionEnd ?? a;
        el.value = el.value.slice(0, a) + t + el.value.slice(z);
        el.focus();
        el.setSelectionRange(a + t.length, a + t.length);
        preview();
      }),
  );
  const save = async (subject, body, msg) => {
    try {
      await api(`/mail/template/${e.key}`, { method: 'PUT', body: { subject, body } });
      toast(msg);
      d.close();
      done();
    } catch (er) {
      d.querySelector('#terr').textContent = er.message;
    }
  };
  d.querySelector('#tsv').onclick = () => save(f.subject.value, f.body.value, 'Template saved');
  if (d.querySelector('#trs'))
    d.querySelector('#trs').onclick = () => {
      if (confirm('Go back to the default wording for this email?')) save('', '', 'Back to the default template');
    };
  preview();
}

async function mailLog(box, reload, sa) {
  const st = JSON.parse(sessionStorage.getItem('ml') || '{"status":"all","q":""}');
  const rows = await api(`/mail/log?status=${st.status}&q=${encodeURIComponent(st.q)}`);
  const failed = rows.filter(r => r.status === 'failed' || (r.status === 'logged' && r.template_key !== 'test')).map(r => r.id);
  box.innerHTML = `${sa ? '' : briefCard()}<div class="filters"><label class="search" style="margin:0">${I('search', 18)}<input id="mq" placeholder="Search email address or subject…" value="${esc(st.q)}"></label>
      ${failed.length ? `<button class="btn primary" id="rall">Send ${failed.length} held or failed</button>` : ''}</div>
    <div class="tabs">${['all', 'sent', 'failed', 'queued', 'skipped', 'logged'].map(k => `<button class="tab ${st.status === k ? 'on' : ''}" data-s="${k}" style="text-transform:capitalize">${k}</button>`).join('')}</div>
    <div class="tblwrap"><table><tr><th>When</th><th>To</th><th>Subject</th>${sa ? '<th>Campus</th>' : ''}<th>Status</th><th></th></tr>
    ${
      rows
        .map(
          r => `<tr><td class="small">${fmt(r.created_at)}</td><td>${esc(r.recipient)}</td><td>${esc(r.subject)}${r.last_error ? `<div class="small" style="color:var(--warn)">${esc(r.last_error)}</div>` : ''}</td>
      ${sa ? `<td>${esc(r.campus || '—')}</td>` : ''}<td><span class="pill ${MAIL_STATUS[r.status] || ''}">${r.status}</span>${r.attempts > 1 ? `<div class="muted small">${r.attempts} tries</div>` : ''}</td>
      <td>${['failed', 'logged', 'skipped'].includes(r.status) && r.template_key !== 'test' ? `<button class="btn soft" data-rs="${r.id}" style="min-height:34px">Resend</button>` : ''}</td></tr>`,
        )
        .join('') || `<tr><td colspan="6" class="muted">No emails here.</td></tr>`
    }</table></div>
    <p class="muted small">Sent = handed to Power Automate. Logged = no flow connected or sending paused. Skipped = that email is switched off. Failed = gave up after 4 tries.</p>`;
  const save = () => sessionStorage.setItem('ml', JSON.stringify(st));
  box.querySelectorAll('[data-s]').forEach(
    b =>
      (b.onclick = () => {
        st.status = b.dataset.s;
        save();
        mailLog(box, reload, sa);
      }),
  );
  $('#mq').onchange = e => {
    st.q = e.target.value;
    save();
    mailLog(box, reload, sa);
  };
  const resend = async ids => {
    const r = await api('/mail/resend', { method: 'POST', body: { ids } });
    toast(`${r.queued} email(s) queued`);
    setTimeout(() => mailLog(box, reload, sa), 1500);
  };
  box.querySelectorAll('[data-rs]').forEach(b => (b.onclick = () => resend([b.dataset.rs])));
  if ($('#rall')) $('#rall').onclick = () => resend(failed);
  wireBrief();
}

function mailGuide(box) {
  const schema = JSON.stringify(
    {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, html: { type: 'string' }, text: { type: 'string' } },
      required: ['to', 'subject', 'html'],
    },
    null,
    2,
  );
  const step = (n, title, html) =>
    `<div class="card"><div style="display:flex;gap:12px"><span class="fnum" style="width:30px;height:30px;flex-basis:30px">${n}</span><div style="flex:1;min-width:0"><b>${title}</b>${html}</div></div></div>`;
  box.innerHTML = `<p class="muted small">Build this once in Power Automate, signed in as an account with "Send As" rights on the Digital Services mailbox. The HTTP trigger is a Premium connector.</p>
    ${step(1, 'Create the flow', `<p>Go to <a href="https://make.powerautomate.com" target="_blank">make.powerautomate.com</a> → <b>+ Create</b> → <b>Instant cloud flow</b> → <b>Skip</b>. Name it <b>ONE Desk – Send Email</b>.</p>`)}
    ${step(2, 'Add the trigger "When a HTTP request is received"', `<p>Set <b>Who can trigger the flow?</b> to <b>Anyone</b>. Paste this into <b>Request Body JSON Schema</b>:</p>${copyBox(schema)}`)}
    ${step(3, 'Check the secret key', `<p>Add <b>Condition</b>. Left box → <b>fx</b> → paste:</p>${copyBox("triggerOutputs()?['headers']?['x-desk-key']")}<p>Middle: <b>is equal to</b>. Right box: the secret key from the <b>Connection</b> tab (use <b>Generate</b> there to make one).</p>`)}
    ${step(
      4,
      'If yes: send the email',
      `<p>Inside <b>True</b> add <b>Send an email from a shared mailbox (V2)</b>:</p>
      <div class="tblwrap"><table><tr><td>Original Mailbox Address</td><td>${copyBox('digitalservices@stmarysgroup.com')}</td></tr><tr><td>To</td><td>Dynamic content → <b>to</b></td></tr>
      <tr><td>Subject</td><td>Dynamic content → <b>subject</b></td></tr><tr><td>Body</td><td>Dynamic content → <b>html</b></td></tr></table></div>
      <p>Then, still inside <b>True</b>, add <b>Response</b> with Status Code <b>200</b> and Body:</p>${copyBox('{ "ok": true }')}`,
    )}
    ${step(5, 'If no: reject the call', `<p>Inside <b>False</b> add <b>Response</b> with Status Code <b>401</b> and Body:</p>${copyBox('{ "error": "bad key" }')}`)}
    ${step(6, 'Save, copy the URL, connect', `<p>Click <b>Save</b>, open the trigger again and copy its <b>HTTP URL</b>. Paste it on the <b>Connection</b> tab with the same secret key, set the public address (e.g. <code>https://stmarys-desk.supercxo.ai</code>), <b>Save</b>, then <b>Send test</b>.</p>`)}
    ${step(
      7,
      'Reach Gmail, Yahoo and every inbox (not spam)',
      `<p>Your domain admin adds these once for <b>stmarysgroup.com</b>:</p>
      <p><b>SPF</b>: if a <code>v=spf1</code> TXT record exists, add <code>include:spf.protection.outlook.com</code> to it (never create a second one). Otherwise add TXT:</p>${copyBox('v=spf1 include:spf.protection.outlook.com -all')}
      <p><b>DKIM</b>: security.microsoft.com → Email &amp; collaboration → Policies &amp; rules → Threat policies → Email authentication settings → DKIM → stmarysgroup.com. Add the two CNAME records it shows, then <b>Enable</b>.</p>
      <p><b>DMARC</b>: add a TXT record named <code>_dmarc</code>:</p>${copyBox('v=DMARC1; p=none; rua=mailto:digitalservices@stmarysgroup.com')}
      <p>Check: open a test email in Gmail → <b>⋮</b> → <b>Show original</b>. SPF, DKIM and DMARC should all say <b>PASS</b>.</p>`,
    )}`;
  wireCopy(box);
}
