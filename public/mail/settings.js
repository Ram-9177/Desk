import { DAYS, H, MODE, ROLE, e, sel } from './core.js';
import { subnav } from './home.js';
import { appsCard, connCards, wireApps, wireConn } from './connections.js';
import { backupCard, budgetCard, wireBackup, wireBudget } from './budget-backup.js';

/* ================= Settings ================= */
export async function settings(main, me) {
  const d = await H.api('/maildesk/settings'),
    cx = d.admin ? await H.api('/maildesk/connections') : null,
    apps = d.admin ? await H.api('/maildesk/apps').catch(() => null) : null,
    bk = d.admin ? await H.api('/maildesk/backup').catch(() => null) : null,
    aib = d.admin ? await H.api('/maildesk/ai-budget').catch(() => null) : null,
    people = d.people,
    pOpts = [['', '—'], ...people.map(p => [p.id, `${p.name} (${p.email})`])];
  const hoursTxt = h => (h ? `${h.days.map(x => DAYS[x]).join(', ')} · ${h.from}–${h.to}` : 'Same as the campus');
  // a deactivated officer or backup is no longer in the staff list: kept in their own row (marked) so a save does not drop them
  const withPerson = (id, name) => (id && !people.some(p => p.id === id) ? [...pOpts, [id, `${name || 'Someone'} (deactivated)`]] : pOpts);
  const offRow = (
    o = {},
  ) => `<div data-o><div class="row"><div><label>Person</label>${sel('u', withPerson(o.user_id, o.name), o.user_id)}</div><div><label>Role</label>${sel('r', Object.entries(ROLE), o.role || 'nodal')}</div>
    <div><label>Backup while on leave</label>${sel('b', withPerson(o.backup_user_id, o.backup_name), o.backup_user_id)}</div><div style="flex:none;align-self:flex-end"><button type="button" class="btn" data-rmo aria-label="Remove officer">Remove</button></div></div>
    ${o.is_active === 0 ? '<div class="err small">This person is deactivated: their backup covers for them. Remove them, or pick someone else.</div>' : ''}</div>`;
  const chCard = c => {
    const def = c.sla.find(p => !p.lane),
      imp = c.sla.find(p => p.lane === 'important');
    return `<section class="card mset" data-ch="${c.id}"><div class="mt-h"><div><h2 style="margin:0">${e(c.address)}</h2><div class="muted small">${e(c.display_name || '')} · ${e(MODE[c.mode])}${c.subscribed ? ' · receiving mail' : c.mode !== 'off' ? ' · not subscribed yet' : ''}${c.last_synced_at ? ` · last sync ${H.shortDate(c.last_synced_at)}` : ''}</div>
        ${c.last_error ? `<div class="err small">${e(c.last_error)}</div>` : ''}</div><div class="mbar"><button type="button" class="btn" data-test>Test connection</button>${c.mode !== 'off' ? '<button type="button" class="btn" data-sync>Check for new mail</button>' : ''}
          ${d.admin ? `<button type="button" class="btn" data-addr ${c.mode !== 'off' ? 'disabled title="Switch the mailbox off first"' : ''}>Change address</button><button type="button" class="btn" data-del>Delete</button>` : ''}</div></div>
      <form data-f="box"><div class="row"><div><label>Mode</label>${sel('mode', Object.entries(MODE), c.mode)}</div><div><label>"We received it" reply</label>${sel(
        'ack_mode',
        [
          ['approve', 'Wait for Confirm (recommended)'],
          ['auto', 'Send by itself'],
        ],
        c.ack_mode,
      )}</div></div>
        <div class="row"><div><label>Display name</label><input name="display_name" value="${e(c.display_name || '')}" maxlength="120" placeholder="Admissions, St. Mary's"></div><div><label>Usual service for Forward</label>${sel('default_service_id', [['', '—'], ...d.services.map(s => [s.id, s.name])], c.default_service_id)}</div></div>
        <label>Signature <small>(added under every reply)</small></label><textarea name="signature" rows="3" maxlength="1000">${e(c.signature || '')}</textarea>
        <label class="small"><input type="checkbox" name="is_files" ${c.is_files ? 'checked' : ''}> Keep this mailbox's attachments in OneDrive (they open from the mail page)</label>
        <label class="small"><input type="checkbox" name="is_hr" ${c.is_hr ? 'checked' : ''}> Job applications mailbox: each sender becomes an HR candidate, and resumes/CVs are saved to OneDrive</label>
        <label>Office hours <small>(the reply clock counts only these)</small></label><div class="muted small">${e(hoursTxt(c.office_hours))}</div>
        <div class="mbar"><label class="small"><input type="checkbox" name="own_hours" ${c.office_hours ? 'checked' : ''}> Own hours:</label>
          ${DAYS.map((x, i) => `<label class="small"><input type="checkbox" name="d${i}" ${(c.office_hours?.days || [1, 2, 3, 4, 5, 6]).includes(i) ? 'checked' : ''}>${x}</label>`).join('')}
          <input type="time" name="from" value="${e(c.office_hours?.from || '09:30')}" aria-label="From"><input type="time" name="to" value="${e(c.office_hours?.to || '17:00')}" aria-label="To"></div>
        <p><button class="btn primary">Save mailbox</button></p></form>
      <form data-f="off"><b>Officers</b> <span class="muted small">(${c.officers.filter(o => o.role === 'nodal').length} nodal, ${c.officers.filter(o => o.role === 'escalation').length} escalation)</span>
        <div class="muted small">Every nodal officer gets this mailbox's mail on their Home and its reminders. No reply in time: the escalation officers, then the campus mail managers. A backup takes over while the officer is on leave.</div>
        <div data-olist>${c.officers.map(o => offRow(o)).join('')}</div>
        <p class="mbar"><button type="button" class="btn" data-addo="nodal">${H.I('plus', 16)}Nodal officer</button><button type="button" class="btn" data-addo="escalation">${H.I('plus', 16)}Escalation officer</button><button class="btn primary">Save officers</button></p></form>
      <form data-f="sla"><b>Reply targets</b> <span class="muted small">(working minutes; 450 = one office day of 7½ h)</span>
        ${[
          ['', 'Needs reply / Review', def],
          ['important', 'Important', imp],
        ]
          .map(
            ([
              lane,
              l,
              p,
            ]) => `<div class="row" data-lane="${lane}"><div><label>${l}: reply within (min)</label><input type="number" name="m" min="5" max="20000" value="${p?.first_response_mins || (lane ? 240 : 450)}"></div>
          <div><label>Reminder at %</label><input type="number" name="w" min="10" max="99" value="${p?.warn_at_pct || 75}"></div><div><label>Escalate at %</label><input type="number" name="x" min="50" max="500" value="${p?.escalate_at_pct || 100}"></div>
          <div><label>Again at % <small>(empty: no)</small></label><input type="number" name="x2" min="101" max="1000" value="${p?.second_escalate_at_pct || ''}"></div></div>`,
          )
          .join('')}
        <p><button class="btn primary">Save targets</button></p></form>
      <form data-f="mem"><b>Other people on this mailbox</b> <span class="muted small">(e.g. the HR team on hr@)</span>
        <div data-list>${c.members
          .map(
            m =>
              `<div class="row" data-m><div>${sel('u', pOpts, m.user_id)}</div><div>${sel(
                'r',
                [
                  ['replier', 'Can reply'],
                  ['viewer', 'Can read'],
                  ['hr', 'HR'],
                ],
                m.role,
              )}</div><button type="button" class="btn" data-rm>Remove</button></div>`,
          )
          .join('')}</div>
        <p class="mbar"><button type="button" class="btn" data-addm>Add person</button><button class="btn primary">Save people</button></p></form></section>`;
  };
  main.innerHTML = `${subnav(me, 'settings')}
    ${cx ? connCards(cx) : `<section class="card"><div class="chead">${H.I('settings', 16)}<span>Connections</span></div><p class="small">Microsoft 365: <b>${d.graph.ready ? 'connected' : 'not connected yet'}</b>. A super admin connects Microsoft 365 and OneDrive here.</p></section>`}
    <section class="card"><div class="chead">${H.I('clock', 16)}<span>Work in the background</span></div>
      <p class="small">Jobs waiting: ${d.jobs?.queued || 0} · failed: ${d.jobs?.failed || 0}${d.ai_today.length ? ` · AI today: ${d.ai_today.map(a => `${e(a.provider)} ${a.calls} calls${a.failures ? `, ${a.failures} failed` : ''}`).join('; ')}` : ''}</p>
      ${d.admin ? `<label class="small"><input type="checkbox" id="kill" ${d.auto_reply_paused ? 'checked' : ''}> Pause every auto-reply (all mailboxes)</label>` : ''}</section>
    ${d.channels.map(chCard).join('')}
    ${
      d.admin
        ? `<form class="card" id="newch"><div class="chead">${H.I('plus', 16)}<span>Add a mailbox</span></div><div class="row"><div><label>Address</label><input name="address" type="email" required placeholder="reach@smru.edu.in"></div><div><label>Display name</label><input name="display_name" maxlength="120"></div></div>
      <p class="muted small">A new mailbox starts Off. Pick the officers, then switch it to Shadow for a week (mail is read and sorted, nothing is sent), then Live.</p><p><button class="btn primary">Add mailbox</button></p></form>`
        : '<p class="muted small card">A super admin adds mailboxes (the Microsoft app can open any mailbox of the organisation, so that choice stays with them).</p>'
    }
    <section class="card"><div class="chead">${H.I('mail', 16)}<span>Reply templates</span></div><p class="muted small">Fill-ins: {{first_name}}, {{name}}, {{ref}}, {{campus}}, {{team}}, {{eta}}, {{mailbox_name}}, {{post}}, {{subject}}. "Received" templates are the auto-reply; "Quick answer" templates appear in the reply box.</p>
      ${d.templates
        .map(
          t => `<div class="mbar mtpl"><b>${e(t.name)}</b><span class="mchip">${e({ auto_ack: 'Received', status: 'Status', manual: 'Quick answer' }[t.kind])}</span><span class="muted small">${t.channel_id ? e(d.channels.find(c => c.id === t.channel_id)?.address || '') : 'all mailboxes'}${t.category ? ` · ${e(t.category)}` : ''}${t.active ? '' : ' · off'}${t.tenant_id ? '' : ' · default'}</span><span class="sp"></span>
        ${t.tenant_id || d.admin ? `<button type="button" class="btn" data-tpl="${t.id}">Edit</button>` : ''}</div>`,
        )
        .join('')}
      <p><button type="button" class="btn" data-tpl="">Add template</button></p></section>
    <section class="card"><div class="chead">${H.I('filter', 16)}<span>Sorting rules</span></div><p class="muted small">Checked before the AI. Noise wins over Important, Important over Auto.</p>
      ${d.rules.map(r => `<div class="mbar"><span>${e({ sender: 'Sender is', domain: 'Domain is', subject_contains: 'Subject has', header: 'Header' }[r.match])} <b>${e(r.value)}</b> → ${e({ noise: 'Noise', important: 'Important', auto: 'Auto-handled', skip_ai: 'Do not send to the AI' }[r.action])}</span><span class="muted small">${r.channel_id ? e(d.channels.find(c => c.id === r.channel_id)?.address || '') : 'all mailboxes'}</span><span class="sp"></span><button type="button" class="btn" data-delrule="${r.id}">Remove</button></div>`).join('') || '<p class="muted small">No rules yet.</p>'}
      <form id="newrule" class="mbar">${sel(
        'match',
        [
          ['sender', 'Sender is'],
          ['domain', 'Domain is'],
          ['subject_contains', 'Subject has'],
          ['header', 'Header (name:value)'],
        ],
        'domain',
      )}<input name="value" required maxlength="255" placeholder="e.g. newsletter.com">
        ${sel(
          'action',
          [
            ['noise', 'Noise'],
            ['important', 'Important'],
            ['auto', 'Auto-handled'],
            ['skip_ai', 'Do not send to the AI'],
          ],
          'noise',
        )}${sel('channel_id', [['', 'All mailboxes'], ...d.channels.map(c => [c.id, c.address])], '')}<button class="btn">Add rule</button></form></section>
    <section class="card"><div class="chead">${H.I('swap', 16)}<span>Suggested service by category</span></div><p class="muted small">When the AI reads a mail's category, Forward suggests this service. An officer always presses Forward.</p>
      ${d.routes.map(r => `<div class="mbar"><span><b>${e(r.category)}</b> → ${e(r.service)}</span><span class="sp"></span><button type="button" class="btn" data-delroute="${r.id}">Remove</button></div>`).join('')}
      <form id="newroute" class="mbar"><input name="category" required maxlength="80" placeholder="e.g. Hostel">${sel(
        'service_id',
        d.services.map(s => [s.id, s.name]),
        '',
      )}<button class="btn">Add</button></form></section>
    <section class="card"><div class="chead">${H.I('clock', 16)}<span>Officers on leave</span></div><p class="muted small">While on leave, an officer's backup gets the mail and the alerts.</p>
      ${d.leave.map(l => `<div class="mbar"><span><b>${e(l.name)}</b> ${e(l.from_day)} to ${e(l.to_day)}</span><span class="sp"></span><button type="button" class="btn" data-delleave="${l.id}">Remove</button></div>`).join('')}
      <form id="newleave" class="mbar">${sel('user_id', pOpts, '')}<input type="date" name="from_day" required aria-label="From"><input type="date" name="to_day" required aria-label="To"><button class="btn">Add leave</button></form></section>
    <section class="card"><div class="chead">${H.I('users', 16)}<span>Mail managers</span></div><p class="muted small">See every mailbox of the campus and get the second escalation. Campus admins are managers already.</p>
      ${d.roles.map(r => `<div class="mbar"><b>${e(r.name)}</b><span class="sp"></span><button type="button" class="btn" data-delrole="${r.user_id}">Remove</button></div>`).join('')}
      <form id="newrole" class="mbar">${sel('user_id', pOpts, '')}<button class="btn">Add manager</button></form></section>
    ${bk ? backupCard(bk) : ''}
    ${aib ? budgetCard(aib) : ''}
    ${
      d.admin
        ? `<section class="card"><div class="chead">${H.I('bolt', 16)}<span>AI providers</span></div><p class="muted small">Tried in order; if one fails (no credit, too busy, a bad answer) the next one is tried, and with none the rules decide or the mail waits in Review. Names, phone numbers and emails are masked before any text is sent. Keys are stored encrypted and never shown again.</p>
      ${
        d.integrations
          .map(
            i => `<div class="mbar"><b>${i.priority}. ${e(i.name)}</b><span class="muted small">${e(i.config.model || '')} · ${e(i.config.baseURL || '')}${i.config.priceIn != null ? ` · $${e(i.config.priceIn)} / $${e(i.config.priceOut)} per 1M` : ' · no prices'} · ${i.active ? 'on' : 'off'}${i.has_key ? '' : ' · no key'}${i.last_test_result ? ` · ${e(i.last_test_result)}` : ''}</span><span class="sp"></span>
        <button type="button" class="btn" data-ai="${i.id}">Edit</button><button type="button" class="btn" data-aitest="${i.id}">Test</button></div>`,
          )
          .join('') || '<p class="muted small">None yet: every mail goes by the rules, else to Review.</p>'
      }
      <p><button type="button" class="btn" data-ai="">Add AI provider</button></p></section>`
        : ''
    }
    ${apps ? appsCard(apps) : ''}`;

  const redraw = () => settings(main, me),
    go = async (fn, m) => {
      try {
        await fn();
        H.toast(m);
        redraw();
      } catch (er) {
        H.toast(er.message);
      }
    };
  if (cx) wireConn(main, cx, go, redraw);
  if (apps) wireApps(main, apps, redraw);
  if (aib) wireBudget(main, aib, redraw);
  if (bk) wireBackup(main, bk, redraw);
  main.querySelectorAll('.mset').forEach(sec => {
    const id = sec.dataset.ch,
      c = d.channels.find(x => x.id === id);
    sec.querySelector('[data-test]').onclick = async () => {
      try {
        const r = await H.api(`/maildesk/channels/${id}/test`, { method: 'POST' });
        H.toast(r.message);
      } catch (er) {
        H.toast(er.message);
      }
    };
    sec
      .querySelector('[data-sync]')
      ?.addEventListener('click', () => go(() => H.api(`/maildesk/channels/${id}/sync`, { method: 'POST' }), 'Checking the inbox'));
    sec.querySelector('[data-f=box]').onsubmit = ev => {
      ev.preventDefault();
      const f = ev.target,
        days = DAYS.map((_, i) => i).filter(i => f['d' + i].checked);
      go(
        () =>
          H.api(`/maildesk/channels/${id}`, {
            method: 'PATCH',
            body: {
              mode: f.mode.value,
              ack_mode: f.ack_mode.value,
              display_name: f.display_name.value,
              signature: f.signature.value,
              default_service_id: f.default_service_id.value,
              is_hr: f.is_hr.checked,
              is_files: f.is_files.checked,
              office_hours: f.own_hours.checked ? { days, from: f.from.value, to: f.to.value } : null,
            },
          }),
        'Mailbox saved',
      );
    };
    const of = sec.querySelector('[data-f=off]'),
      wireO = () => of.querySelectorAll('[data-rmo]').forEach(b => (b.onclick = () => b.closest('[data-o]').remove()));
    of.querySelectorAll('[data-addo]').forEach(
      b =>
        (b.onclick = () => {
          of.querySelector('[data-olist]').insertAdjacentHTML('beforeend', offRow({ role: b.dataset.addo }));
          wireO();
        }),
    );
    wireO();
    of.onsubmit = ev => {
      ev.preventDefault();
      const officers = [...of.querySelectorAll('[data-o]')]
        .map(r => ({
          user_id: r.querySelector('[name=u]').value,
          role: r.querySelector('[name=r]').value,
          backup_user_id: r.querySelector('[name=b]').value || null,
        }))
        .filter(o => o.user_id);
      go(() => H.api(`/maildesk/channels/${id}/officers`, { method: 'PUT', body: { officers } }), 'Officers saved');
    };
    sec.querySelector('[data-addr]')?.addEventListener('click', () => {
      const dl = H.dlg(`<h2>Change the address</h2><label>New address</label><input name="address" type="email" required value="${e(c.address)}">`, async f => {
        await H.api(`/maildesk/channels/${id}`, { method: 'PATCH', body: { address: f.address.value } });
        H.toast('Address changed');
        redraw();
      });
      void dl;
    });
    sec.querySelector('[data-del]')?.addEventListener('click', () => {
      if (confirm(`Delete ${c.address} from ONE Desk? The mailbox itself stays in Outlook.`))
        go(() => H.api(`/maildesk/channels/${id}`, { method: 'DELETE' }), 'Mailbox deleted');
    });
    sec.querySelector('[data-f=sla]').onsubmit = ev => {
      ev.preventDefault();
      const policies = [...ev.target.querySelectorAll('[data-lane]')].map(r => ({
        lane: r.dataset.lane || null,
        first_response_mins: Number(r.querySelector('[name=m]').value),
        warn_at_pct: Number(r.querySelector('[name=w]').value),
        escalate_at_pct: Number(r.querySelector('[name=x]').value),
        second_escalate_at_pct: r.querySelector('[name=x2]').value ? Number(r.querySelector('[name=x2]').value) : null,
      }));
      go(() => H.api(`/maildesk/channels/${id}/sla`, { method: 'PUT', body: { policies } }), 'Targets saved');
    };
    const mf = sec.querySelector('[data-f=mem]'),
      wireRm = () => mf.querySelectorAll('[data-rm]').forEach(b => (b.onclick = () => b.closest('[data-m]').remove()));
    mf.querySelector('[data-addm]').onclick = () => {
      mf.querySelector('[data-list]').insertAdjacentHTML(
        'beforeend',
        `<div class="row" data-m><div>${sel('u', pOpts, '')}</div><div>${sel(
          'r',
          [
            ['replier', 'Can reply'],
            ['viewer', 'Can read'],
            ['hr', 'HR'],
          ],
          'replier',
        )}</div><button type="button" class="btn" data-rm>Remove</button></div>`,
      );
      wireRm();
    };
    wireRm();
    mf.onsubmit = ev => {
      ev.preventDefault();
      const members = [...mf.querySelectorAll('[data-m]')]
        .map(r => ({ user_id: r.querySelector('[name=u]').value, role: r.querySelector('[name=r]').value }))
        .filter(m => m.user_id);
      go(() => H.api(`/maildesk/channels/${id}/members`, { method: 'PUT', body: { members } }), 'People saved');
    };
    void c;
  });
  if (main.querySelector('#newch'))
    main.querySelector('#newch').onsubmit = ev => {
      ev.preventDefault();
      go(
        () => H.api('/maildesk/channels', { method: 'POST', body: { address: ev.target.address.value, display_name: ev.target.display_name.value } }),
        'Mailbox added',
      );
    };
  main
    .querySelector('#kill')
    ?.addEventListener('change', ev =>
      go(
        () => H.api('/maildesk/switches', { method: 'PUT', body: { auto_reply_paused: ev.target.checked } }),
        ev.target.checked ? 'Auto-replies paused' : 'Auto-replies on',
      ),
    );
  main.querySelector('#newrule').onsubmit = ev => {
    ev.preventDefault();
    const f = ev.target;
    go(
      () =>
        H.api('/maildesk/rules', {
          method: 'POST',
          body: { match: f.match.value, value: f.value.value, action: f.action.value, channel_id: f.channel_id.value || null },
        }),
      'Rule added',
    );
  };
  main
    .querySelectorAll('[data-delrule]')
    .forEach(b => (b.onclick = () => go(() => H.api('/maildesk/rules/' + b.dataset.delrule, { method: 'DELETE' }), 'Rule removed')));
  main.querySelector('#newroute').onsubmit = ev => {
    ev.preventDefault();
    go(() => H.api('/maildesk/routes', { method: 'POST', body: { category: ev.target.category.value, service_id: ev.target.service_id.value } }), 'Saved');
  };
  main
    .querySelectorAll('[data-delroute]')
    .forEach(b => (b.onclick = () => go(() => H.api('/maildesk/routes/' + b.dataset.delroute, { method: 'DELETE' }), 'Removed')));
  main.querySelector('#newleave').onsubmit = ev => {
    ev.preventDefault();
    const f = ev.target;
    go(
      () => H.api('/maildesk/leave', { method: 'POST', body: { user_id: f.user_id.value, from_day: f.from_day.value, to_day: f.to_day.value } }),
      'Leave added',
    );
  };
  main
    .querySelectorAll('[data-delleave]')
    .forEach(b => (b.onclick = () => go(() => H.api('/maildesk/leave/' + b.dataset.delleave, { method: 'DELETE' }), 'Removed')));
  main.querySelector('#newrole').onsubmit = ev => {
    ev.preventDefault();
    go(() => H.api('/maildesk/roles', { method: 'PUT', body: { user_id: ev.target.user_id.value, role: 'manager' } }), 'Manager added');
  };
  main
    .querySelectorAll('[data-delrole]')
    .forEach(b => (b.onclick = () => go(() => H.api('/maildesk/roles', { method: 'PUT', body: { user_id: b.dataset.delrole, role: null } }), 'Removed')));
  main.querySelectorAll('[data-tpl]').forEach(
    b =>
      (b.onclick = () => {
        const t = d.templates.find(x => x.id === b.dataset.tpl) || { kind: 'manual', active: 1 };
        const dl = H.dlg(
          `<h2>${t.id ? 'Edit template' : 'New template'}</h2><label>Kind</label>${sel(
            'kind',
            [
              ['auto_ack', 'Received (auto-reply)'],
              ['manual', 'Quick answer'],
              ['status', 'Status'],
            ],
            t.kind,
          )}
      <label>Name</label><input name="name" required maxlength="120" value="${e(t.name || '')}"><label>Mailbox</label>${sel('channel_id', [['', 'All mailboxes'], ...d.channels.map(c => [c.id, c.address])], t.channel_id)}
      <label>Only for category <small>(optional, as the AI names it)</small></label><input name="category" maxlength="80" value="${e(t.category || '')}">
      <label>Text</label><textarea name="body" rows="9" required maxlength="8000">${e(t.body || '')}</textarea><label class="small"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> On</label>
      ${t.id ? '<p><button type="button" class="btn" id="tdel">Delete template</button></p>' : ''}`,
          async f => {
            const body = {
              kind: f.kind.value,
              name: f.name.value,
              channel_id: f.channel_id.value || null,
              category: f.category.value || null,
              body: f.body.value,
              active: f.active.checked,
            };
            await H.api(t.id ? '/maildesk/templates/' + t.id : '/maildesk/templates', { method: t.id ? 'PATCH' : 'POST', body });
            H.toast('Template saved');
            redraw();
          },
        );
        dl.querySelector('#tdel')?.addEventListener('click', async () => {
          if (!confirm('Delete this template?')) return;
          try {
            await H.api('/maildesk/templates/' + t.id, { method: 'DELETE' });
            dl.close();
            H.toast('Deleted');
            redraw();
          } catch (er) {
            H.toast(er.message);
          }
        });
      }),
  );
  main.querySelectorAll('[data-ai]').forEach(
    b =>
      (b.onclick = () => {
        const i = d.integrations.find(x => x.id === b.dataset.ai) || { config: {}, priority: d.integrations.length + 1 };
        const dl = H.dlg(
          `<h2>${i.id ? 'Edit AI provider' : 'Add AI provider'}</h2>
      <label>Provider</label><select name="provider"><option value="openai" ${i.config.provider !== 'anthropic' ? 'selected' : ''}>OpenAI-compatible (OpenAI, Groq, xAI, a local Ollama…)</option><option value="anthropic" ${i.config.provider === 'anthropic' ? 'selected' : ''}>Anthropic (Claude)</option></select>
      <p class="muted small" id="aihint"></p>
      <label>Name</label><input name="name" required maxlength="120" value="${e(i.name || '')}" placeholder="OpenAI nano"><label>API address</label><input name="baseURL" required value="${e(i.config.baseURL || '')}" placeholder="https://api.openai.com/v1">
      <label>Model</label><input name="model" required value="${e(i.config.model || '')}" placeholder="gpt-5-nano"><label>Key ${i.has_key ? '<small>(leave empty to keep the saved key)</small>' : ''}</label><input name="apiKey" type="password" autocomplete="off" ${i.id ? '' : 'required'}>
      <div class="row"><div><label>Order</label><input name="priority" type="number" min="1" max="99" value="${i.priority}"></div><div><label>Reasoning effort <small>(optional)</small></label><input name="reasoningEffort" value="${e(i.config.reasoningEffort || '')}" placeholder="minimal"></div></div>
      <div class="row"><div><label>Price in <small>(US$ per 1 million input tokens)</small></label><input name="priceIn" type="number" min="0" step="0.001" value="${e(i.config.priceIn ?? '')}" placeholder="from the provider's price list"></div>
        <div><label>Price out <small>(US$ per 1 million output tokens)</small></label><input name="priceOut" type="number" min="0" step="0.001" value="${e(i.config.priceOut ?? '')}"></div></div>
      <p class="muted small">The prices let ONE Desk count spending against the monthly AI budget. Copy them from the provider's pricing page for this model.</p>
      <label class="small"><input type="checkbox" name="noTemperature" ${i.config.noTemperature ? 'checked' : ''}> The model takes no temperature setting</label><label class="small"><input type="checkbox" name="active" ${i.active || !i.id ? 'checked' : ''}> On</label>
      ${i.id ? '<p><button type="button" class="btn" id="aidel">Delete provider</button></p>' : ''}`,
          async f => {
            const body = {
              name: f.name.value,
              provider: f.provider.value,
              baseURL: f.baseURL.value,
              model: f.model.value,
              priority: Number(f.priority.value),
              reasoningEffort: f.reasoningEffort.value,
              noTemperature: f.noTemperature.checked,
              priceIn: f.priceIn.value,
              priceOut: f.priceOut.value,
              active: f.active.checked,
              ...(f.apiKey.value ? { apiKey: f.apiKey.value } : {}),
            };
            await H.api(i.id ? '/maildesk/integrations/' + i.id : '/maildesk/integrations', { method: i.id ? 'PATCH' : 'POST', body });
            H.toast('Saved');
            redraw();
          },
        );
        // the provider decides the address, the model names and what "effort" means; Claude's are filled in when it is picked
        {
          const f = dl.querySelector('form'),
            hint = dl.querySelector('#aihint'),
            effortLabel = f.reasoningEffort.closest('div').querySelector('label'),
            noTemp = f.noTemperature.closest('label');
          const show = fill => {
            const claude = f.provider.value === 'anthropic';
            hint.innerHTML = claude
              ? 'Claude, with the key from <b>platform.claude.com → API keys</b>. Paste the key below: it is stored encrypted and never shown again. Then press <b>Test</b>.'
              : 'Any OpenAI-compatible API: the address ends in /v1 (e.g. https://api.openai.com/v1).';
            f.baseURL.placeholder = claude ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
            f.model.placeholder = claude ? 'claude-opus-5-5' : 'gpt-5-nano';
            f.reasoningEffort.placeholder = claude ? 'low' : 'minimal';
            effortLabel.innerHTML = claude
              ? 'Effort <small>(low, medium, high, xhigh or max; low suits mail)</small>'
              : 'Reasoning effort <small>(optional)</small>';
            noTemp.hidden = claude;
            if (fill && claude) {
              if (!f.name.value) f.name.value = 'Claude';
              if (!f.baseURL.value || /openai|groq|x\.ai|ollama|\/v1\/?$/i.test(f.baseURL.value)) f.baseURL.value = 'https://api.anthropic.com';
              if (!f.model.value || !/^claude-/.test(f.model.value)) f.model.value = 'claude-opus-5-5';
              if (!f.reasoningEffort.value || f.reasoningEffort.value === 'minimal') f.reasoningEffort.value = 'low';
              if (!f.priceIn.value) f.priceIn.value = '4';
              if (!f.priceOut.value) f.priceOut.value = '20';
            }
          };
          f.provider.onchange = () => show(true);
          show(false);
        }
        dl.querySelector('#aidel')?.addEventListener('click', async () => {
          if (!confirm('Delete this AI provider?')) return;
          try {
            await H.api('/maildesk/integrations/' + i.id, { method: 'DELETE' });
            dl.close();
            redraw();
          } catch (er) {
            H.toast(er.message);
          }
        });
      }),
  );
  main.querySelectorAll('[data-aitest]').forEach(
    b =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await H.api(`/maildesk/integrations/${b.dataset.aitest}/test`, { method: 'POST' });
          H.toast(r.message);
          redraw();
        } catch (er) {
          H.toast(er.message);
          b.disabled = false;
        }
      }),
  );
}
