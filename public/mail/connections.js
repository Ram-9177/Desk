import { H, e, sel } from './core.js';

/* ================= Connections: Microsoft 365 (mailboxes) and OneDrive (resumes and CVs) ================= */
const steps = t =>
  t
    ? `<ul class="msteps">${t.steps.map(x => `<li class="${x.ok ? 'ok' : 'bad'}">${H.I(x.ok ? 'check' : 'x', 14)}<span>${e(x.text)}</span></li>`).join('')}</ul><div class="muted small">Tested ${H.shortDate(t.at)}</div>`
    : '';
const stateChip = (on, tested) =>
  !on
    ? '<span class="mchip">Not connected</span>'
    : tested?.ok
      ? '<span class="mchip sla-closed">Connected · tested</span>'
      : tested
        ? '<span class="mchip sla-overdue">Connected · test failed</span>'
        : '<span class="mchip sla-hold">Saved · not tested yet</span>';
export function connCards(cx) {
  const m = cx.ms365,
    o = cx.onedrive;
  return `<section class="card mconn" id="c365"><div class="mt-h"><div class="chead">${H.I('mail', 16)}<span>Microsoft 365 (the mailboxes)</span></div>${stateChip(m.connected, m.last_test)}</div>
    <details ${m.connected ? '' : 'open'}><summary class="small">How to get these (Entra admin centre, once)</summary><ol class="small">
      <li>entra.microsoft.com → App registrations → New registration → name it <b>ONE Desk</b> → Register.</li>
      <li>Copy the <b>Application (client) ID</b> and <b>Directory (tenant) ID</b> from its Overview page.</li>
      <li>Certificates &amp; secrets → New client secret → copy its <b>Value</b> (shown once).</li>
      <li>API permissions → Add → Microsoft Graph → <b>Application permissions</b> → ${cx.permissions.mail.map(x => `<b>${e(x)}</b>`).join(', ')}, and for OneDrive <b>${e(cx.permissions.onedrive.join(', '))}</b> → <b>Grant admin consent</b>.</li>
      <li>Microsoft sends new-mail notices to <span class="mono">${e(m.notify_url)}</span> (must be the site's https address).</li></ol></details>
    ${m.source === 'env' ? '<p class="muted small">Now using the keys in the server\'s .env file. Saving here replaces them.</p>' : ''}
    <form id="f365"><div class="row"><div><label>Directory (tenant) ID</label><input name="tenant_id" required value="${e(m.tenant_id)}" placeholder="0206568c-1515-49fd-90d4-f6dad0784500" autocomplete="off"></div>
      <div><label>Application (client) ID</label><input name="client_id" required value="${e(m.client_id)}" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autocomplete="off"></div></div>
      <label>Client secret ${m.has_secret && m.source === 'app' ? '<small>(saved; leave empty to keep it)</small>' : ''}</label><input name="client_secret" type="password" autocomplete="new-password" ${m.has_secret && m.source === 'app' ? '' : 'required'}>
      <label>Mailbox to test with <small>(optional)</small></label><input name="mailbox" type="email" placeholder="reach@smru.edu.in">
      <p class="mbar"><button class="btn primary">Save and test</button>${m.connected ? '<button type="button" class="btn" id="t365">Test again</button>' : ''}${m.source === 'app' ? '<button type="button" class="btn" id="d365">Disconnect</button>' : ''}</p></form>
    <div id="r365">${steps(m.last_test)}</div></section>
  <section class="card mconn" id="cod"><div class="mt-h"><div class="chead">${H.I('file', 16)}<span>OneDrive (resumes and CVs)</span></div>${stateChip(o.connected, o.last_test)}</div>
    <p class="muted small">Resumes and CVs that arrive by mail are kept in one account's OneDrive, in this folder. Use a shared account such as hr@, not a person's own, so the files stay when people move on. Files open only through ONE Desk; no public link is made.${m.connected ? '' : ' Connect Microsoft 365 first: OneDrive uses the same app.'}</p>
    <form id="fod"><div class="row"><div><label>OneDrive of</label><input name="account" type="email" required value="${e(o.account || '')}" placeholder="hr@smru.edu.in"></div>
      <div><label>Resumes folder</label><input name="folder" value="${e(o.folder || 'Resumes')}" maxlength="200"></div><div><label>Mail files folder</label><input name="files_folder" value="${e(o.files_folder || 'Mail files')}" maxlength="200"></div></div>
      <p class="mbar"><button class="btn primary" ${m.connected ? '' : 'disabled'}>Save and test</button>${o.connected ? '<button type="button" class="btn" id="tod">Test again</button><button type="button" class="btn" id="dod">Disconnect</button>' : ''}
      ${o.web_url ? `<a class="btn" href="${e(o.web_url)}" target="_blank" rel="noopener">Open the folder</a>` : ''}</p></form>
    <div id="rod">${steps(o.last_test)}</div></section>`;
}
export function wireConn(main, cx, go, redraw) {
  const show = (id, r) => {
    main.querySelector(id).innerHTML = steps(r);
  };
  const test365 = async mailbox => {
    const r = await H.api('/maildesk/connections/ms365/test', { method: 'POST', body: { mailbox } });
    H.toast(r.ok ? 'Microsoft 365 works' : 'Test failed: see the steps');
    return r;
  };
  const f = main.querySelector('#f365');
  f.onsubmit = async ev => {
    ev.preventDefault();
    const sb = ev.submitter;
    sb.disabled = true;
    try {
      await H.api('/maildesk/connections/ms365', {
        method: 'PUT',
        body: { tenant_id: f.tenant_id.value.trim(), client_id: f.client_id.value.trim(), client_secret: f.client_secret.value.trim() || undefined },
      });
      await test365(f.mailbox.value.trim());
      redraw();
    } catch (er) {
      H.toast(er.message);
      sb.disabled = false;
    }
  };
  main.querySelector('#t365')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try {
      show('#r365', await test365(f.mailbox.value.trim()));
    } catch (er) {
      H.toast(er.message);
    }
    ev.target.disabled = false;
  });
  main.querySelector('#d365')?.addEventListener('click', () => {
    if (confirm('Disconnect Microsoft 365? Mail stops coming in until it is connected again.'))
      go(() => H.api('/maildesk/connections/ms365', { method: 'DELETE' }), 'Disconnected');
  });
  const fo = main.querySelector('#fod'),
    testOd = async () => {
      const r = await H.api('/maildesk/connections/onedrive/test', { method: 'POST' });
      H.toast(r.ok ? 'OneDrive works' : 'Test failed: see the steps');
      return r;
    };
  fo.onsubmit = async ev => {
    ev.preventDefault();
    const sb = ev.submitter;
    sb.disabled = true;
    try {
      await H.api('/maildesk/connections/onedrive', {
        method: 'PUT',
        body: { account: fo.account.value.trim(), folder: fo.folder.value.trim(), files_folder: fo.files_folder.value.trim() },
      });
      await testOd();
      redraw();
    } catch (er) {
      H.toast(er.message);
      sb.disabled = false;
    }
  };
  main.querySelector('#tod')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try {
      show('#rod', await testOd());
    } catch (er) {
      H.toast(er.message);
    }
    ev.target.disabled = false;
  });
  main.querySelector('#dod')?.addEventListener('click', () => {
    if (confirm('Disconnect OneDrive? Files already saved stay in OneDrive.'))
      go(() => H.api('/maildesk/connections/onedrive', { method: 'DELETE' }), 'Disconnected');
  });
}

/* ================= Connected apps: plug in any API you buy (super admin) ================= */
const EXAMPLES = {
  whatsapp: {
    name: 'WhatsApp: escalations to the manager',
    events: ['mail.escalated'],
    content_type: 'json',
    auth_header: 'Authorization',
    template:
      '{\n  "to": "91XXXXXXXXXX",\n  "type": "text",\n  "text": { "body": "{{ref}} escalated ({{mailbox}}): {{subject}} from {{from_name}}. Open: {{link}}" }\n}',
  },
  sms: {
    name: 'SMS: new important mail',
    events: ['mail.received'],
    content_type: 'form',
    auth_header: 'Authorization',
    template: 'to=91XXXXXXXXXX&message=New mail {{ref}} in {{mailbox}}: {{subject}}',
  },
  crm: { name: 'CRM / lead sheet: every new mail', events: ['mail.received'], format: 'standard' },
};
export function appsCard(a) {
  return `<section class="card"><div class="chead">${H.I('swap', 16)}<span>Connected apps</span></div>
    <p class="muted small">Plug in any API you buy (WhatsApp, SMS, CRM, a lead sheet…): it is told about mail events, with its own key. Nothing to code: set the address, the key and what it should receive. Each call is signed (header X-OneDesk-Signature) and tried again if the app is down.</p>
    ${
      a.apps
        .map(
          x => `<div class="mbar mapp"><b>${e(x.name)}</b><span class="mchip ${x.active ? 'sla-closed' : ''}">${x.active ? 'On' : 'Off'}</span>
      <span class="muted small">${e(x.events.map(v => v.replace('mail.', '')).join(', '))} · ${x.tenant_id ? e(a.campuses.find(c => c.id === x.tenant_id)?.code || '') : 'all campuses'}${x.has_key ? ' · key saved' : ''}</span>
      <span class="sp"></span><button type="button" class="btn" data-apptest="${x.id}">Test</button><button type="button" class="btn" data-app="${x.id}">Edit</button>
      ${x.last_result ? `<div class="small ${/^Delivered/.test(x.last_result) ? 'muted' : 'err'}" style="flex-basis:100%">${e(x.last_result)} · ${H.shortDate(x.last_at)}</div>` : ''}</div>`,
        )
        .join('') || '<p class="muted small">No app connected yet.</p>'
    }
    <p class="mbar"><button type="button" class="btn" data-app="">${H.I('plus', 16)}Connect an app</button>${Object.entries(EXAMPLES)
      .map(([k, x]) => `<button type="button" class="btn" data-app="" data-ex="${k}">${e(x.name.split(':')[0])} example</button>`)
      .join('')}</p></section>`;
}
export function wireApps(main, a, redraw) {
  main.querySelectorAll('[data-apptest]').forEach(
    b =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await H.api(`/maildesk/apps/${b.dataset.apptest}/test`, { method: 'POST' });
          H.toast(r.message);
          redraw();
        } catch (er) {
          H.toast(er.message);
          b.disabled = false;
        }
      }),
  );
  main.querySelectorAll('[data-app]').forEach(
    b =>
      (b.onclick = () => {
        const x = a.apps.find(y => y.id === b.dataset.app) || {
          format: 'template',
          content_type: 'json',
          method: 'POST',
          auth_header: 'Authorization',
          active: true,
          events: [],
          ...(EXAMPLES[b.dataset.ex] || {}),
        };
        if (!x.format) x.format = 'template';
        const dl = H.dlg(
          `<h2>${x.id ? 'Edit app' : 'Connect an app'}</h2>
      <label>Name</label><input name="name" required maxlength="120" value="${e(x.name || '')}" placeholder="WhatsApp alerts">
      <div class="row"><div><label>Address (from the app's API guide)</label><input name="url" required value="${e(x.url || '')}" placeholder="https://api.provider.com/v1/messages"></div><div style="flex:0 0 110px"><label>Method</label>${sel(
        'method',
        [
          ['POST', 'POST'],
          ['PUT', 'PUT'],
        ],
        x.method,
      )}</div></div>
      <div class="row"><div><label>Key header</label><input name="auth_header" value="${e(x.auth_header || 'Authorization')}" placeholder="Authorization or X-Api-Key"></div>
        <div><label>Key ${x.has_key ? '<small>(saved; empty keeps it)</small>' : '<small>(e.g. Bearer abc123, as the app wants it)</small>'}</label><input name="auth_value" type="password" autocomplete="new-password"></div></div>
      <label>Send it when</label><div class="mbar">${Object.entries(a.events)
        .map(([k, l]) => `<label class="small"><input type="checkbox" name="ev" value="${k}" ${x.events.includes(k) ? 'checked' : ''}> ${e(l)}</label>`)
        .join('')}</div>
      <label>For</label>${sel('tenant_id', [['', 'All campuses'], ...a.campuses.map(c => [c.id, `${c.code}: ${c.name}`])], x.tenant_id)}
      <label>What to send</label>${sel(
        'format',
        [
          ['template', "The app's own format (write it below)"],
          ['standard', "ONE Desk's standard JSON (for apps built for it)"],
        ],
        x.format,
        'id="afmt"',
      )}
      <div id="atpl"><div class="row"><div><label>Body type</label>${sel(
        'content_type',
        [
          ['json', 'JSON'],
          ['form', 'Form (a=1&b=2)'],
          ['text', 'Plain text'],
        ],
        x.content_type,
      )}</div></div>
        <label>Body <small>(fill-ins: ${a.fill_ins.map(v => `{{${v}}}`).join(' ')})</small></label><textarea name="template" rows="7" class="mono">${e(x.template || '')}</textarea></div>
      <details id="astd"><summary class="small">What the standard JSON looks like</summary><pre class="small mono" style="white-space:pre-wrap">${e(JSON.stringify(JSON.parse(a.sample), null, 2))}</pre></details>
      <label class="small"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> On</label>
      ${x.id ? '<p class="mbar"><label class="small"><input type="checkbox" name="newsig"> Make a new signing secret</label><button type="button" class="btn" id="appdel">Delete app</button></p>' : ''}`,
          async f => {
            const body = {
              name: f.name.value,
              url: f.url.value.trim(),
              method: f.method.value,
              auth_header: f.auth_header.value.trim(),
              events: [...f.querySelectorAll('[name=ev]:checked')].map(i => i.value),
              tenant_id: f.tenant_id.value || null,
              format: f.format.value,
              content_type: f.content_type.value,
              template: f.template.value,
              active: f.active.checked,
              ...(f.auth_value.value ? { auth_value: f.auth_value.value } : {}),
              ...(f.newsig?.checked ? { new_signing_secret: true } : {}),
            };
            const r = await H.api(x.id ? '/maildesk/apps/' + x.id : '/maildesk/apps', { method: x.id ? 'PATCH' : 'POST', body });
            if (r.signing_secret)
              H.dlg(
                `<h2>Signing secret</h2><p class="small">Give this to whoever set up the app, if it checks the X-OneDesk-Signature header (HMAC-SHA256 of "timestamp.body"). It is shown only now.</p><input class="mono" readonly value="${e(r.signing_secret)}" data-selall>`,
                async () => {},
              );
            document.querySelectorAll('[data-selall]').forEach(i => {
              i.onclick = () => i.select();
            }); // set here: the page runs no inline handler (Content-Security-Policy)
            H.toast('App saved: press Test to try it');
            redraw();
          },
        );
        dl.querySelector('button[value=ok]').textContent = 'Save';
        const shown = () => {
          const t = dl.querySelector('#afmt').value === 'template';
          dl.querySelector('#atpl').hidden = !t;
          dl.querySelector('#astd').open = !t;
        };
        shown();
        dl.querySelector('#afmt').onchange = shown;
        dl.querySelector('#appdel')?.addEventListener('click', async () => {
          if (!confirm('Delete this app? It stops getting events.')) return;
          try {
            await H.api('/maildesk/apps/' + x.id, { method: 'DELETE' });
            dl.close();
            H.toast('App deleted');
            redraw();
          } catch (er) {
            H.toast(er.message);
          }
        });
      }),
  );
}

/* ================= HR: candidates from the job-applications mailbox, resumes from OneDrive ================= */
export const STAGES = [
  ['new', 'New'],
  ['shortlisted', 'Shortlisted'],
  ['interview', 'Interview'],
  ['offered', 'Offered'],
  ['hired', 'Hired'],
  ['rejected', 'Rejected'],
  ['on_hold', 'On hold'],
];
export const STAGE = Object.fromEntries(STAGES);
