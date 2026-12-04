import { PRIORITIES, FORM_TYPES, DEFAULT_LISTS, FIELD_TYPES } from '../shared.js';
import { $, esc, toast } from '../ui/base.js';
import { I, ICONS, S, api, cap, customFields, dlg, svcIcon } from '../ui/components.js';
import { tenantObj } from '../ui/nav.js';
import { deptPicker } from './tenants.js';

export async function services(main) {
  const [svcs, users, slaCfg] = await Promise.all([api('/services'), api('/users'), api('/sla')]);
  const campusSla = slaCfg.targets || {};
  // SLA for this team (department): its own target hours per priority; empty = the main team's, else the campus default
  const slaBox = (s = {}) => {
    const par = s.parent_id ? svcs.find(x => x.id === s.parent_id) : null;
    return `<b style="display:block;margin-top:20px">SLA for this team</b><div class="muted small">Working hours to close, by priority. Leave a box empty to use ${par ? `${esc(par.name)}'s (then the campus default)` : 'the campus default'}. Set on <a href="#/c/sla">SLA &amp; points</a>.</div>
      <div class="row slarow">${PRIORITIES.slice()
        .reverse()
        .map(
          p =>
            `<div><label style="text-transform:capitalize">${p}</label><input type="number" min="1" step="1" inputmode="numeric" name="sla_${p}" value="${s.sla?.[p] || ''}" placeholder="${par?.sla?.[p] || campusSla[p] || ''} h"></div>`,
        )
        .join('')}</div>`;
  };
  const eligible = users.filter(u => u.is_active);
  const iconPick = cur =>
    `<div class="iconpick">${ICONS.map((ic, i) => `<label><input type="radio" name="icon" value="${ic}" ${ic === cur ? 'checked' : ''}><span class="chip c${i % 5}">${I(ic, 20)}</span></label>`).join('')}</div>`;
  const fields = (s = {}) => `<label>Service name</label><input name="name" required value="${esc(s.name || '')}" placeholder="e.g. Plumbing">
    ${s.id ? '' : '<label>Code <small>(2–12 letters or digits, no spaces; used in QR links)</small></label><input name="code" required maxlength="12" pattern="[A-Za-z0-9\\-]{2,12}" title="2–12 letters or digits, no spaces" placeholder="e.g. ADM" style="text-transform:uppercase">'}
    <label>Description</label><input name="description" value="${esc(s.description || '')}" placeholder="What this service covers">
    <label>Icon</label>${iconPick(s.id ? svcIcon(s) : 'grid')}
    ${typePick(s.form_schema || { form_type: 'general' })}
    <label>Part of <small>(make this a sub-team, e.g. Electrical under Maintenance)</small></label><select name="parent_id"><option value="">— Main team (not a sub-team) —</option>${svcs
      .filter(x => !x.parent_id && x.id !== s.id)
      .map(x => `<option value="${x.id}" ${x.id === s.parent_id ? 'selected' : ''}>${esc(x.name)}</option>`)
      .join('')}</select>
    <label>Service providers / nodal officers <small>(any number; they get this team's tickets${s.id && svcs.some(x => x.parent_id === s.id) ? ' and see its sub-teams' : ''})</small></label>${pickMany(
      'prov',
      (s.members || []).map(m => m.id),
    )}
    <label>Escalation officers <small>(any number; only they get the ticket when it misses its target; none = the main team's, else the admin)</small></label>${pickMany(
      'escs',
      (s.escalation_users || []).map(m => m.id),
    )}
    <label>Escalate after <small>(working hours past the target; 0 = the moment it is missed; empty = the campus setting${s.parent_id ? ' or the main team’s' : ''})</small></label><input name="escalate_after_hours" type="number" min="0" step="0.5" inputmode="decimal" placeholder="Campus setting" value="${s.escalate_after_hours ?? ''}">
    <label>Tickets a day <small>(how many new tickets the team takes each day; empty = no limit)</small></label><input name="daily_cap" type="number" min="0" step="1" inputmode="numeric" placeholder="No limit" value="${s.daily_cap || ''}">
    <div class="muted small">Example: 100. If 500 students raise a ticket today, the first 100 reach the team today. The others get a queue number, are told how many are ahead of them, and reach the team 100 a day on the next working days.</div>`;
  const pickMany = (name, sel) =>
    `<div class="svcpick">${eligible.map(u => `<label><input type="checkbox" name="${name}" value="${u.id}" ${sel.includes(u.id) ? 'checked' : ''}> ${esc(u.name)}${u.role === 'tenant_admin' ? ' <small>(admin)</small>' : ''}</label>`).join('') || '<span class="muted small">Add people first.</span>'}</div>`;
  const checked = (f, n) => [...f.querySelectorAll(`[name=${n}]:checked`)].map(x => x.value);
  const members = f => checked(f, 'prov');
  main.innerHTML = `<div class="sechead" style="margin-top:0"><span class="muted small">What requestors see on the portal. Each team needs at least one provider; a team can have sub-teams with their own providers, limit and queue.</span>
      ${S.me.user.role === 'super_admin' && S.me.tenants.filter(t => t.org_id === tenantObj()?.org_id).length > 1 ? `<button class="btn soft" id="reuse">${I('copy', 18)} Reuse departments</button>` : ''}<button class="btn primary" id="add">${I('plus', 18)} New service</button></div>
    ${svcs
      .filter(s => !s.parent_id)
      .flatMap(s => [s, ...svcs.filter(x => x.parent_id === s.id)])
      .concat(svcs.filter(s => s.parent_id && !svcs.some(x => x.id === s.parent_id)))
      .map(
        (
          s,
          i,
        ) => `<div class="svc ${s.is_active ? '' : 'dim'}" style="cursor:default${s.parent_id ? ';margin-left:28px;width:calc(100% - 28px);box-sizing:border-box;border-left:3px solid var(--amber)' : ''}"><span class="chip c${i % 5}">${I(svcIcon(s), 22)}</span>
      <span class="t"><b>${esc(s.name)} <span class="muted small mono">${esc(s.code)}</span> <span class="pill c4">${FORM_TYPES[s.form_schema.form_type] || 'General'}</span>${s.is_active ? '' : ' <span class="pill s-closed">inactive</span>'}</b><span class="muted small">${esc(s.description || '')}</span><br>
      ${s.members.map(m => `<span class="plate">${esc(m.name)}</span>`).join('') || '<span class="pill s-rejected" style="margin-top:6px">No provider assigned</span>'}
      <span class="muted small" style="display:block;margin-top:6px">${I('alert', 13)} Escalates to ${esc((s.escalation_users || []).map(x => x.name).join(', ') || (s.parent_id ? 'the main team’s officers' : 'admin'))}${s.escalate_after_hours != null ? ` · ${s.escalate_after_hours ? `${s.escalate_after_hours} working h after the target` : 'as soon as the target is missed'}` : ''}</span>
      ${
        Object.keys(s.sla || {}).length
          ? `<span class="muted small" style="display:block;margin-top:4px">${I('clock', 13)} Own SLA: ${PRIORITIES.slice()
              .reverse()
              .filter(p => s.sla[p])
              .map(p => `${cap(p)} ${s.sla[p]}h`)
              .join(' · ')}</span>`
          : ''
      }
      ${s.parent_id ? `<span class="muted small" style="display:block;margin-top:4px">${I('grid', 13)} Sub-team of ${esc(svcs.find(x => x.id === s.parent_id)?.name || '')}</span>` : ''}
      ${s.daily_cap ? `<span class="muted small" style="display:block;margin-top:4px">${I('clock', 13)} Takes ${s.daily_cap} tickets a day${s.queue?.waiting ? ` · <strong>${s.queue.waiting} waiting in the queue</strong>` : ''}</span>` : ''}</span>
      <div class="svcacts"><button class="btn soft" data-e="${s.id}">Edit</button><button class="btn" data-act="${s.id}">${s.is_active ? 'Deactivate' : 'Activate'}</button><button class="btn danger" data-del="${s.id}">Delete</button></div></div>`,
      )
      .join('')}
    <p class="muted small">Working hours, default targets and hold reasons are under <a href="#/c/sla">SLA &amp; points</a>.</p>
    <p class="muted small">QR link for one service: ${location.origin}${location.pathname}#/d/${tenantObj().slug}?service=CODE</p>`;
  const qHead = `<b style="display:block;margin-top:20px">Questions on the form</b><div class="muted small">Extra questions for this service. Requestors always give their own details, the location and a subject first. Tick Required for questions people must answer. A dropdown option called Other lets people type their own answer.</div><div id="fb"></div>`;
  // reuse departments made on another campus of this tenant: copies of their forms, SLA and sub-teams; this campus picks its own people
  if ($('#reuse'))
    $('#reuse').onclick = () => {
      const others = S.me.tenants.filter(t => t.org_id === tenantObj()?.org_id && t.id !== S.tenant);
      const d = dlg(
        `<h2>Reuse departments</h2><p class="muted small" style="margin-top:0">Copy departments from another campus of ${esc(tenantObj()?.org_name || 'this tenant')} to ${esc(tenantObj()?.name || 'this campus')}.</p>
      <label>From</label><select name="from"><option value="">Pick a campus</option>${others.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select><div id="dpk"></div>`,
        async f => {
          const ids = [...f.querySelectorAll('[name=dsv]:checked')].map(x => x.value);
          if (!ids.length) throw new Error('Pick at least one department');
          const made = await api('/services/copy', { method: 'POST', body: { from_tenant: f.from.value, service_ids: ids } });
          toast(`${made.length} added: now pick their people`);
          services(main);
        },
        'Reuse',
      );
      d.querySelector('[name=from]').onchange = e =>
        deptPicker(
          d.querySelector('#dpk'),
          e.target.value,
          svcs.map(x => x.code),
        );
    };
  $('#add').onclick = () => {
    let fb;
    const d = dlg(`<h2>New service</h2>${fields()}${slaBox()}${qHead}`, async f => {
      const s = await api('/services', {
        method: 'POST',
        body: {
          sla: Object.fromEntries(PRIORITIES.map(p => [p, f.elements['sla_' + p].value])),
          code: f.elements.code.value,
          name: f.elements.name.value,
          description: f.elements.description.value,
          escalation_user_ids: checked(f, 'escs'),
          parent_id: f.elements.parent_id.value || null,
          daily_cap: f.elements.daily_cap.value,
          escalate_after_hours: f.elements.escalate_after_hours.value,
          form_schema: { fields: fb.get(), icon: f.elements.icon.value, ...typeOf(f) },
        },
      });
      if (members(f).length) await api(`/services/${s.id}/members`, { method: 'PUT', body: { user_ids: members(f) } });
      toast('Service created');
      services(main);
    });
    d.style.maxWidth = '680px';
    wireType(d);
    fb = formBuilder(d.querySelector('#fb'), []);
    // suggest a short code from the name (initials of the main words) until the admin types their own
    const nm = d.querySelector('[name=name]'),
      cd = d.querySelector('[name=code]');
    let typed = false;
    cd.oninput = () => {
      typed = true;
      cd.value = cd.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
    };
    nm.addEventListener('input', () => {
      if (typed) return;
      const w = nm.value.split(/[^A-Za-z0-9]+/).filter(x => x && !/^(and|of|the|for|other)$/i.test(x));
      cd.value = (w.length > 1 ? w.map(x => x[0]).join('') : (w[0] || '').slice(0, 6)).toUpperCase().slice(0, 12);
    });
  };
  main.querySelectorAll('[data-act]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.act),
          off = !!s.is_active,
          subs = svcs.filter(x => x.parent_id === s.id && x.is_active).length;
        dlg(
          `<h2>${off ? 'Deactivate' : 'Activate'} ${esc(s.name)}?</h2><p class="muted">${off ? `It leaves the portal, so no new tickets can be raised for it${subs ? ` or for its ${subs} sub-team${subs === 1 ? '' : 's'}` : ''}. Its open tickets stay with the team, and you can activate it again any time.` : `It shows on the portal again and takes new tickets${subs ? `, and so ${subs === 1 ? 'does its sub-team' : `do its ${subs} sub-teams`}` : ''}.`}</p>`,
          async () => {
            await api('/services/' + s.id, { method: 'PATCH', body: { is_active: off ? 0 : 1 } });
            toast(off ? 'Service deactivated' : 'Service activated');
            services(main);
          },
        ).querySelector('button[value=ok]').textContent = off ? 'Deactivate' : 'Activate';
      }),
  );
  main.querySelectorAll('[data-del]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.del);
        const d = dlg(
          `<h2>Delete ${esc(s.name)}?</h2><p class="muted">This removes the service, its providers list, escalation officers, SLA and notices for good. Only a service that never had a ticket can be deleted; otherwise deactivate it.</p>`,
          async () => {
            await api('/services/' + s.id, { method: 'DELETE' });
            toast('Service deleted');
            services(main);
          },
        );
        const ok = d.querySelector('button[value=ok]');
        ok.textContent = 'Delete';
        ok.classList.add('danger-solid');
      }),
  );
  main.querySelectorAll('[data-e]').forEach(
    b =>
      (b.onclick = () => {
        const s = svcs.find(x => x.id === b.dataset.e),
          { icon, ...schema } = s.form_schema;
        let fb;
        const d = dlg(
          `<h2>Edit ${esc(s.name)}</h2>${fields(s)}${qHead}
      ${slaBox(s)}
      <label style="font-weight:400"><input type="checkbox" name="is_active" ${s.is_active ? 'checked' : ''}> Active (shown on the portal)</label>
      ${s.linked && S.me.user.role === 'super_admin' ? `<label style="font-weight:400"><input type="checkbox" name="sync_linked"> Also give the same name, description and form to this department on ${esc(s.linked)} <small>(their people, SLA and hours stay their own)</small></label>` : ''}`,
          async f => {
            await api(`/services/${s.id}`, {
              method: 'PATCH',
              body: {
                sync_linked: !!f.elements.sync_linked?.checked,
                name: f.elements.name.value,
                description: f.elements.description.value,
                escalation_user_ids: checked(f, 'escs'),
                parent_id: f.elements.parent_id.value || null,
                daily_cap: f.elements.daily_cap.value,
                escalate_after_hours: f.elements.escalate_after_hours.value,
                form_schema: { fields: fb.get(), icon: f.elements.icon.value, ...typeOf(f) },
                is_active: f.elements.is_active.checked ? 1 : 0,
                sla: Object.fromEntries(PRIORITIES.map(p => [p, f.elements['sla_' + p].value])),
              },
            });
            await api(`/services/${s.id}/members`, { method: 'PUT', body: { user_ids: members(f) } });
            toast('Saved');
            services(main);
          },
        );
        d.style.maxWidth = '680px';
        wireType(d);
        fb = formBuilder(d.querySelector('#fb'), schema.fields);
      }),
  );
}

// Form type for a service: which built-in question sets the raise form asks.
const FT_HINT = {
  general: 'Just a location box',
  location: 'Block · Floor · Location / room',
  student: 'Branch · Student ID · Department',
  both: 'Student details + Block · Floor · Room',
  food: 'Rate a meal (no ticket) or report a serious problem (ticket)',
};
function typePick(sch) {
  const ft = FORM_TYPES[sch.form_type] ? sch.form_type : 'general',
    l = { ...DEFAULT_LISTS, ...(sch.lists || {}) };
  const ta = (n, label, hint, v) =>
    `<div class="tl" data-l="${n}"><label>${label} <small>${hint}</small></label><textarea name="l_${n}" rows="4" placeholder="One per line">${esc(v.join('\n'))}</textarea></div>`;
  return `<label>Form type <small>(the questions requestors answer for this service)</small></label>
    <div class="ftypes">${Object.entries(FORM_TYPES)
      .map(
        ([k, lab]) =>
          `<label class="ftype"><input type="radio" name="form_type" value="${k}" ${k === ft ? 'checked' : ''}><span><b>${lab}</b><small>${FT_HINT[k]}</small></span></label>`,
      )
      .join('')}</div>
    <div class="row tls">${ta('block', 'Blocks', '(empty = people type it)', l.block)}${ta('floor', 'Floors', '', l.floor)}</div>`;
}
function wireType(d) {
  const f = d.querySelector('form'),
    sync = () => {
      const t = f.elements.form_type.value;
      d.querySelectorAll('.tl').forEach(x => {
        x.style.display = ['location', 'both'].includes(t) ? '' : 'none';
      });
      d.querySelectorAll('.ftype').forEach(x => x.classList.toggle('on', x.querySelector('input').checked));
    };
  f.querySelectorAll('[name=form_type]').forEach(r => (r.onchange = sync));
  sync();
}
const typeOf = f => {
  const lines = n =>
    f.elements['l_' + n].value
      .split('\n')
      .map(x => x.trim())
      .filter(Boolean);
  return { form_type: f.elements.form_type.value, lists: { block: lines('block'), floor: lines('floor') } };
};

// Visual builder for a service's extra questions, with a live preview of the requestor's form.
const TYPE_NAMES = {
  short_text: 'Short answer',
  long_text: 'Paragraph',
  number: 'Number',
  date: 'Date',
  select: 'Dropdown (pick one)',
  multi_select: 'Multiple choice (pick many)',
  phone: 'Phone number',
  email: 'Email address',
  yes_no: 'Yes / No',
};
function formBuilder(box, initial = []) {
  const fields = initial.map(f => ({ ...f, options: f.options || [] })),
    hasOpts = t => t === 'select' || t === 'multi_select';
  const slug = s =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  const get = () => {
    const used = new Set(fields.filter(f => f.key).map(f => f.key));
    return fields
      .filter(f => String(f.label || '').trim())
      .map(f => {
        let key = f.key;
        if (!key) {
          const base = slug(f.label) || 'question';
          key = base;
          for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
          used.add(key);
        }
        const o = { key, label: f.label.trim(), type: f.type, required: !!f.required };
        if (hasOpts(f.type)) o.options = f.options.map(x => x.trim()).filter(Boolean);
        else if (f.placeholder) o.placeholder = f.placeholder;
        return o;
      });
  };
  const preview = () => {
    const q = get();
    box.querySelector('.preview').innerHTML = `<div class="muted small" style="margin-bottom:-6px">${I('search', 14)} Preview of the extra questions</div>${
      q.length
        ? customFields({ form_schema: { fields: q.map(f => (hasOpts(f.type) && f.options.length < 1 ? { ...f, options: ['…'] } : f)) } })
        : '<p class="muted small">No extra questions yet.</p>'
    }`;
    box.querySelectorAll('.preview input,.preview select,.preview textarea').forEach(el => {
      el.disabled = true;
      el.removeAttribute('name');
    });
  };
  const draw = () => {
    box.innerHTML = `<div class="flist">${fields
      .map(
        (f, i) => `<div class="fld" data-i="${i}">
      <div class="fhead"><span class="fnum">${i + 1}</span><input data-k="label" value="${esc(f.label || '')}" placeholder="Question, e.g. Asset tag">
        <select data-k="type">${FIELD_TYPES.map(t => `<option value="${t}" ${t === f.type ? 'selected' : ''}>${TYPE_NAMES[t]}</option>`).join('')}</select></div>
      ${
        hasOpts(f.type)
          ? `<textarea data-k="options" placeholder="One choice per line, e.g.&#10;Wi-Fi&#10;Laptop&#10;Printer">${esc(f.options.join('\n'))}</textarea>`
          : ['yes_no', 'date'].includes(f.type)
            ? ''
            : `<input data-k="placeholder" value="${esc(f.placeholder || '')}" placeholder="Hint inside the box, e.g. LAP-0231">`
      }
      <div class="fact"><label class="switch"><input type="checkbox" data-k="required" ${f.required ? 'checked' : ''}> Required</label><span class="sp"></span>
        <button type="button" class="btn" data-m="-1" ${i ? '' : 'disabled'} title="Move up">↑</button>
        <button type="button" class="btn" data-m="1" ${i < fields.length - 1 ? '' : 'disabled'} title="Move down">↓</button>
        <button type="button" class="btn danger" data-x title="Remove question">✕</button></div></div>`,
      )
      .join('')}</div>
      <button type="button" class="btn soft" data-add style="width:100%">${I('plus', 16)} Add a question</button><div class="preview"></div>`;
    preview();
  };
  box.addEventListener('input', e => {
    const el = e.target.closest('[data-k]');
    if (!el) return;
    const f = fields[+el.closest('.fld').dataset.i],
      k = el.dataset.k;
    if (k === 'required') f.required = el.checked;
    else if (k === 'options') f.options = el.value.split('\n');
    else f[k] = el.value;
    k === 'type' ? draw() : preview();
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const i = +b.closest('.fld')?.dataset.i;
    if (b.dataset.add !== undefined) {
      fields.push({ label: '', type: 'short_text', required: false, options: [] });
      draw();
      box.querySelector('.fld:last-child [data-k=label]').focus();
    } else if (b.dataset.m) {
      const j = i + +b.dataset.m;
      [fields[i], fields[j]] = [fields[j], fields[i]];
      draw();
    } else if (b.dataset.x !== undefined) {
      fields.splice(i, 1);
      draw();
    }
  });
  draw();
  return {
    get: () => {
      const bad = fields.find(f => f.label?.trim() && hasOpts(f.type) && f.options.filter(x => x.trim()).length < 2);
      if (bad) throw new Error(`"${bad.label}" needs at least two choices`);
      return get();
    },
  };
}
