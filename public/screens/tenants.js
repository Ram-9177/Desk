import { CAMPUS_FEATURES, campusOff } from '../shared.js';
import { $, esc, toast } from '../ui/base.js';
import { I, S, api, dlg, formVals } from '../ui/components.js';
import { route } from '../router.js';

export async function tenants(main) {
  // Tenants (organisations) and their campuses. People of a tenant can be put on teams in any of its campuses.
  const [orgs, me] = await Promise.all([api('/orgs'), api('/me')]);
  S.me.tenants = me.tenants;
  const list = me.tenants;
  const featCell = t => {
    const off = campusOff(t);
    return off.length
      ? `<span class="pill p-medium" title="Switched off: ${esc(
          CAMPUS_FEATURES.filter(f => off.includes(f[0]))
            .map(f => f[1])
            .join(', '),
        )}">${CAMPUS_FEATURES.length - off.length} of ${CAMPUS_FEATURES.length} on</span>`
      : '<span class="pill p-low">All on</span>';
  };
  const campusRows = cs =>
    cs
      .map(
        t => `<tr class="${t.is_active ? '' : 'dim'}"><td class="mono">${esc(t.code)}</td><td>${esc(t.name)}</td><td><a href="#/d/${t.slug}" target="_blank">/d/${esc(t.slug)}</a></td><td>${t.reopen_window_days}</td>
    <td>${featCell(t)}</td><td style="white-space:nowrap"><button class="btn soft" data-feat="${t.id}">${I('settings', 15)} Features</button> ${orgs.length > 1 ? `<button class="btn" data-move="${t.id}">Move</button> ` : ''}<button class="btn" data-t="${t.id}" data-a="${t.is_active ? 0 : 1}">${t.is_active ? 'Deactivate' : 'Activate'}</button></td></tr>`,
      )
      .join('');
  main.innerHTML = `<p class="muted" style="margin-top:0">A <b>tenant</b> is an organisation; its <b>campuses</b> each have their own portal, departments, campus admins and reports. The people of a tenant can be put on teams in any of its campuses.</p>
    <p><button class="btn primary" id="addorg">${I('plus', 16)} New tenant</button></p>
    ${orgs
      .map(
        o => `<div class="card tn-org"><div class="tn-orgh"><div><b>${esc(o.name)}</b> <span class="mono muted small">${esc(o.code)}</span><div class="muted small">${o.campuses.length} campus${o.campuses.length === 1 ? '' : 'es'}</div></div>
      <span class="sp"></span><button class="btn soft" data-ren="${o.id}">Rename</button><button class="btn primary" data-addc="${o.id}">${I('plus', 16)} New campus</button></div>
      ${o.campuses.length ? `<div class="tblbox keep tn-tbl"><table><tr><th>Code</th><th>Name</th><th>Portal</th><th>Reopen days</th><th>Features</th><th></th></tr>${campusRows(o.campuses)}</table></div>` : '<p class="muted small">No campuses yet.</p>'}</div>`,
      )
      .join('')}
    <p class="muted">To add a campus admin, switch to the campus (top right), then People → Add person → Campus admin. To reuse a campus's departments on another, use New campus, or Services → Reuse departments.</p>
    <div class="card"><b>Same-day duplicate reports</b><div class="muted small">When people report the same problem at the same place on the same day, later reports join the first ticket.</div>
      <label>When a report matches today's ticket</label><select id="mm"><option value="silent">Add it to that ticket automatically</option><option value="confirm">Ask the person "Same issue?" first</option></select></div>`;
  api('/merge-mode').then(m => {
    $('#mm').value = m.mode;
  });
  $('#mm').onchange = async e => {
    try {
      await api('/merge-mode', { method: 'PUT', body: { mode: e.target.value } });
      toast('Saved');
    } catch (er) {
      toast(er.message);
    }
  };
  $('#addorg').onclick = () =>
    dlg(
      `<h2>New tenant</h2><p class="muted small" style="margin-top:0">An organisation, e.g. a university. Add its campuses next.</p><label>Code</label><input name="code" required placeholder="SMRU" maxlength="10"><label>Name</label><input name="name" required placeholder="St. Mary's Rehabilitation University">`,
      async f => {
        await api('/orgs', { method: 'POST', body: formVals(f) });
        toast('Tenant added');
        tenants(main);
      },
    );
  main.querySelectorAll('[data-ren]').forEach(
    b =>
      (b.onclick = () => {
        const o = orgs.find(x => x.id === b.dataset.ren);
        dlg(`<h2>Rename tenant</h2><label>Name</label><input name="name" required value="${esc(o.name)}">`, async f => {
          await api('/orgs/' + o.id, { method: 'PATCH', body: formVals(f) });
          toast('Saved');
          tenants(main);
        });
      }),
  );
  // a new campus in a tenant, optionally starting with departments reused from one of its campuses (their people are picked per campus)
  main.querySelectorAll('[data-addc]').forEach(
    b =>
      (b.onclick = () => {
        const o = orgs.find(x => x.id === b.dataset.addc);
        const d = dlg(
          `<h2>New campus · ${esc(o.name)}</h2><label>Code</label><input name="code" required placeholder="HYD" maxlength="10"><label>Name</label><input name="name" required placeholder="${esc(o.name)} - Hyderabad">
      <label>Slug (URL)</label><input name="slug" required placeholder="hyd"><label>Reopen window days</label><input name="reopen_window_days" type="number" value="7">
      ${o.campuses.length ? `<label>Departments</label><select name="copy_from"><option value="">Start empty</option>${o.campuses.map(c => `<option value="${c.id}">Reuse from ${esc(c.name)}</option>`).join('')}</select><div id="dpk"></div>` : ''}`,
          async f => {
            const ids = [...f.querySelectorAll('[name=dsv]:checked')].map(x => x.value),
              v = formVals(f);
            const t = await api('/tenants', {
              method: 'POST',
              body: {
                code: v.code,
                name: v.name,
                slug: v.slug,
                reopen_window_days: v.reopen_window_days,
                org_id: o.id,
                ...(v.copy_from && ids.length ? { copy_from: v.copy_from, service_ids: ids } : {}),
              },
            });
            toast(ids.length ? `Campus added with ${ids.length} department${ids.length === 1 ? '' : 's'}: pick their people under Services` : 'Campus added');
            S.tenant = t.id;
            S.me = null;
            route();
          },
          'Add campus',
        );
        const cf = d.querySelector('[name=copy_from]');
        if (cf) cf.onchange = () => deptPicker(d.querySelector('#dpk'), cf.value);
      }),
  );
  main.querySelectorAll('[data-move]').forEach(
    b =>
      (b.onclick = () => {
        const t = list.find(x => x.id === b.dataset.move);
        dlg(
          `<h2>Move ${esc(t.name)}</h2><p class="muted small" style="margin-top:0">The campus and the people whose home campus it is move to the other tenant.</p><label>Tenant</label><select name="org_id">${orgs.map(o => `<option value="${o.id}" ${o.id === t.org_id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`,
          async f => {
            await api('/tenants/' + t.id, { method: 'PATCH', body: { org_id: f.org_id.value } });
            toast('Moved');
            S.me = null;
            tenants(main);
          },
          'Move',
        );
      }),
  );
  main.querySelectorAll('[data-t]').forEach(
    b =>
      (b.onclick = () => {
        const off = b.dataset.a === '0',
          nm = list.find(x => x.id === b.dataset.t)?.name || 'this campus';
        dlg(
          `<h2>${off ? 'Deactivate' : 'Activate'} ${esc(nm)}?</h2><p class="muted">${off ? 'Its portal closes: nobody can raise or track a ticket there, and its staff cannot work tickets, until you activate it again. Nothing is deleted.' : 'Its portal opens again and its staff can work tickets.'}</p>`,
          async () => {
            await api('/tenants/' + b.dataset.t, { method: 'PATCH', body: { is_active: Number(b.dataset.a) } });
            toast(off ? 'Campus deactivated' : 'Campus activated');
            tenants(main);
          },
          off ? 'Deactivate' : 'Activate',
        );
      }),
  );
  // switch whole parts of the app on or off for one campus (Canteen, Notice board, Policies, Mail desk: off until turned on)
  main.querySelectorAll('[data-feat]').forEach(
    b =>
      (b.onclick = () => {
        const t = list.find(x => x.id === b.dataset.feat),
          off = campusOff(t);
        dlg(
          `<h2>Features · ${esc(t.name)}</h2><p class="muted small" style="margin-top:0">Switch on what this campus uses and off what it doesn't. Switched off, it disappears for requesters, staff and admins of this campus; nothing is deleted, and switching it back on brings everything back.</p>
      ${CAMPUS_FEATURES.map(([k, l, d]) => `<label class="cfrow"><span><b>${esc(l)}</b><small>${esc(d)}</small></span><input type="checkbox" class="tgl" name="cf" value="${k}" ${off.includes(k) ? '' : 'checked'} role="switch"></label>`).join('')}`,
          async f => {
            const cf = [...f.querySelectorAll('[name=cf]')];
            await api('/tenants/' + t.id, {
              method: 'PATCH',
              body: { features_off: cf.filter(x => !x.checked).map(x => x.value), features_on: cf.filter(x => x.checked).map(x => x.value) },
            });
            toast('Saved for ' + t.name);
            S.me = null;
            S.foodFor = S.canteenFor = S.mailFor = null;
            await route();
          },
        );
      }),
  ); // the Mail tab and the others are asked for again
}
// the main departments of a campus as checkboxes (to reuse them on another campus); their sub-teams come with them
export async function deptPicker(box, fromId, taken = []) {
  if (!fromId) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = '<p class="muted small">Loading…</p>';
  const svcs = (await api('/services', { tenant: fromId })).filter(x => !x.parent_id);
  box.innerHTML = svcs.length
    ? `<div class="svcpick">${svcs.map(x => `<label><input type="checkbox" name="dsv" value="${x.id}" ${taken.includes(x.code) ? 'disabled' : 'checked'}> ${esc(x.name)} <span class="mono muted small">${esc(x.code)}</span>${taken.includes(x.code) ? ' <span class="muted small">(already here)</span>' : ''}</label>`).join('')}</div>
    <p class="muted small">Copied: form, SLA targets, hours and sub-teams. Not copied: the people and escalation person (pick this campus's own under Services).</p>`
    : '<p class="muted small">That campus has no departments yet.</p>';
}

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
