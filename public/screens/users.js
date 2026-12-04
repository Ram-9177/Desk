import { ADMIN_FEATURES, featuresOff } from '../shared.js';
import { $, app, esc, fmt, toast } from '../ui/base.js';
import { I, S, api, dlg, formVals } from '../ui/components.js';
import { tenantObj } from '../ui/nav.js';
import { logout } from './staff.js';
import { botFor } from './bot.js';
import { route } from '../router.js';

// one-off pop-up showing a temporary password with a copy button
function showTemp(title, u, pw) {
  const d = document.createElement('dialog');
  d.innerHTML = `<form method="dialog"><h2>${title}</h2><p class="muted small">Share these with ${esc(u.name)}. They were also emailed to ${esc(u.email)}. At first sign-in they must set their own password.</p>
    <div class="card" style="box-shadow:none"><div class="muted small">Email</div><b>${esc(u.email)}</b><div class="muted small" style="margin-top:8px">Temporary password</div><b class="mono" style="font-size:20px">${esc(pw)}</b></div>
    <p class="row"><button class="btn" type="button" id="cpw">${I('copy', 18)} Copy</button><button class="btn primary" value="ok">Done</button></p></form>`;
  document.body.append(d);
  d.showModal();
  d.onclose = () => d.remove();
  d.querySelector('#cpw').onclick = () =>
    navigator.clipboard
      .writeText(`ONE Desk sign-in\nEmail: ${u.email}\nTemporary password: ${pw}\n${location.origin}${location.pathname}#/login`)
      .then(() => toast('Copied'));
}

// Features of a campus admin (super admin only): ticked = they can use it; all ticked = a full admin
const featPick = (
  off = [],
) => `<div class="featwrap"><label>Features <small>(what this campus admin can see and use)</small></label><div class="featbox"><div class="feat-h"><label class="chk" style="margin:0"><input type="checkbox" id="featAll" ${off.length ? '' : 'checked'}> <b>All features</b></label>
  <span class="muted small" id="featN"></span></div><div class="muted small" style="margin:2px 0 8px">Untick what this admin should not see. Tickets, Home and their own profile always stay.</div>
  ${ADMIN_FEATURES.map(([k, l, d]) => `<label class="featrow"><input type="checkbox" name="feat" value="${k}" ${off.includes(k) ? '' : 'checked'}><span><b>${esc(l)}</b><small>${esc(d)}</small></span></label>`).join('')}</div></div>`;
const wireFeat = (root, roleSel) => {
  const box = root.querySelector('.featwrap'),
    boxes = [...root.querySelectorAll('[name=feat]')],
    all_ = root.querySelector('#featAll');
  const sync = () => {
    const on = boxes.filter(b => b.checked).length;
    all_.checked = on === boxes.length;
    all_.indeterminate = on > 0 && on < boxes.length;
    root.querySelector('#featN').textContent = on === boxes.length ? 'Full admin' : `Limited admin · ${on} of ${boxes.length}`;
  };
  all_.onchange = () => {
    boxes.forEach(b => {
      b.checked = all_.checked;
    });
    sync();
  };
  boxes.forEach(b => (b.onchange = sync));
  sync();
  const show = () => {
    box.hidden = roleSel && roleSel.value !== 'tenant_admin';
  };
  if (roleSel) roleSel.addEventListener('change', show);
  show();
};
const featOffOf = root => [...root.querySelectorAll('[name=feat]')].filter(b => !b.checked).map(b => b.value);
export async function users(main, { sa }) {
  const rows = await api('/users'),
    me = S.me.user;
  const st = JSON.parse(sessionStorage.getItem('uf') || '{"tab":"all","q":""}');
  const canManage = u => sa || u.role === 'provider' || u.id === me.id;
  const roleName = r => ({ tenant_admin: 'Admin', provider: 'Provider' })[r] || r;
  const draw = () => {
    const q = st.q.toLowerCase(),
      list = rows.filter(
        u =>
          (st.tab === 'all' ? u.is_active : st.tab === 'inactive' ? !u.is_active : u.is_active && u.role === st.tab) &&
          (!q || `${u.name} ${u.email} ${u.phone || ''}`.toLowerCase().includes(q)),
      );
    const n = k => rows.filter(u => (k === 'all' ? u.is_active : k === 'inactive' ? !u.is_active : u.is_active && u.role === k)).length;
    main.innerHTML = `<div class="filters"><label class="search" style="margin:0">${I('search', 18)}<input id="uq" placeholder="Search name, email, phone…" value="${esc(st.q)}"></label>
      <button class="btn primary" id="add">${I('plus', 18)} Add person</button></div>
      <div class="tabs">${[
        ['all', 'All active'],
        ['tenant_admin', 'Admins'],
        ['provider', 'Providers'],
        ['inactive', 'Inactive'],
      ]
        .map(([k, l]) => `<button class="tab ${st.tab === k ? 'on' : ''}" data-t="${k}">${l} · ${n(k)}</button>`)
        .join('')}</div>
      <div class="tlist">${
        list
          .map(
            u => `<div class="trow ${u.is_active ? '' : 'dim'}" style="cursor:default;align-items:flex-start">
        <span class="avatar">${esc(
          u.name
            .split(' ')
            .map(w => w[0])
            .slice(0, 2)
            .join('')
            .toUpperCase(),
        )}</span>
        <div class="tm"><b>${esc(u.name)}${u.id === me.id ? ' <span class="muted small">(you)</span>' : ''}</b>
          <div class="sub"><span>${esc(u.email)}</span>${u.phone ? `·<span>${esc(u.phone)}</span>` : ''}</div>
          <div class="sub" style="margin-top:4px"><span class="pill ${u.role === 'tenant_admin' ? 'p-int' : 'c4'}">${roleName(u.role)}</span>
            ${
              u.role === 'tenant_admin'
                ? (off =>
                    off.length
                      ? `<span class="pill p-medium" title="Turned off: ${esc(
                          ADMIN_FEATURES.filter(x => off.includes(x[0]))
                            .map(x => x[1])
                            .join(', '),
                        )}">Limited · ${ADMIN_FEATURES.length - off.length} of ${ADMIN_FEATURES.length} features</span>`
                      : '<span class="pill p-low">All features</span>')(featuresOff(u))
                : ''
            }
            ${u.must_change_pw ? '<span class="pill p-medium">Must set password</span>' : ''}${!u.is_active ? '<span class="pill s-closed">Inactive</span>' : ''}
            ${u.campuses?.length > 1 ? `<span class="pill p-low" title="Works on these campuses of the tenant">${I('building', 12)} ${esc(u.campuses.join(' · '))}</span>` : u.home_code && u.home_code !== tenantObj()?.code ? `<span class="pill p-low" title="Home campus">${I('building', 12)} ${esc(u.home_code)}</span>` : ''}
            <span>${u.services ? I('grid', 13) + ' ' + esc(u.services) : u.is_active ? `<span style="color:var(--hold)">No services${u.campuses?.length > 1 ? ' here' : ''}</span>` : ''}</span>
            <span>· last sign-in ${u.last_login_at ? fmt(u.last_login_at) : 'never'}</span></div></div>
        ${
          canManage(u)
            ? `<div class="uact"><button class="btn soft" data-e="${u.id}">Edit</button>
          ${u.id !== me.id && u.is_active && (sa || !u.shared) ? `<button class="btn" data-r="${u.id}">Reset password</button>` : ''}
          ${u.id !== me.id && (sa || !u.shared) ? `<button class="btn ${u.is_active ? 'danger' : ''}" data-a="${u.id}">${u.is_active ? 'Deactivate' : 'Activate'}</button>` : ''}
          ${!sa && u.shared ? '<span class="muted small" style="max-width:180px">Also works on other campuses: the super admin switches them off or resets the password.</span>' : ''}</div>`
            : ''
        }
      </div>`,
          )
          .join('') || `<div class="empty card">${I('users', 40)}<p>No one here.</p></div>`
      }</div>`;
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          st.tab = b.dataset.t;
          save();
          draw();
        }),
    );
    $('#uq').oninput = e => {
      st.q = e.target.value;
      save();
      const pos = e.target.selectionStart;
      draw();
      $('#uq').focus();
      $('#uq').setSelectionRange(pos, pos);
    };
    $('#add').onclick = async () => {
      const sv = (await api('/services')).filter(s => s.is_active);
      dlg(
        `<h2>Add person</h2><label>Full name</label><input name="name" required><label>Email</label><input name="email" type="email" required>
      <label>Phone</label><input name="phone" type="tel"><label>Role</label><select name="role"><option value="provider">Service provider</option>${sa ? '<option value="tenant_admin">Campus admin</option>' : ''}</select>
      <label>Services <small>(the tickets they handle)</small></label>
      <div class="svcpick">${sv.map(s => `<label><input type="checkbox" name="svc" value="${s.id}"> ${esc(s.name)}</label>`).join('') || '<span class="muted small">No services yet. Add them under Services.</span>'}</div>
      ${sa ? featPick() : ''}
      <p class="muted small">They are emailed a welcome with their role, services, sign-in link and a temporary password.</p>`,
        async f => {
          const r = await api('/users', {
            method: 'POST',
            body: {
              ...formVals(f),
              svc: undefined,
              feat: undefined,
              service_ids: [...f.querySelectorAll('[name=svc]:checked')].map(x => x.value),
              ...(sa && f.role.value === 'tenant_admin' ? { features_off: featOffOf(f) } : {}),
            },
          });
          showTemp('Account created', formVals(f), r.temp_password);
          reload();
        },
      );
      if (sa) {
        const d = document.querySelector('dialog[open]');
        wireFeat(d, d.querySelector('[name=role]'));
      }
    };
    main.querySelectorAll('[data-e]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.e);
          dlg(
            `<h2>Edit ${esc(u.name)}</h2><label>Full name</label><input name="name" required value="${esc(u.name)}"><label>Email <small>(used to sign in)</small></label><input name="email" type="email" required value="${esc(u.email)}" ${!sa && u.shared ? 'readonly title="Works on other campuses too: the super admin changes the email"' : ''}>
        <label>Phone</label><input name="phone" type="tel" value="${esc(u.phone || '')}">
        ${u.id === me.id ? '<label>Current password <small>(only to change your email)</small></label><input name="current_password" type="password" autocomplete="current-password">' : ''}
        ${sa && u.id !== me.id ? `<label>Role</label><select name="role"><option value="provider" ${u.role === 'provider' ? 'selected' : ''}>Service provider</option><option value="tenant_admin" ${u.role === 'tenant_admin' ? 'selected' : ''}>Campus admin</option></select>${featPick(featuresOff(u))}` : ''}`,
            async f => {
              const body = { ...formVals(f), feat: undefined };
              if (sa && u.id !== me.id && f.role.value === 'tenant_admin') body.features_off = featOffOf(f);
              await api('/users/' + u.id, { method: 'PATCH', body });
              toast('Saved');
              reload();
            },
          );
          if (sa && u.id !== me.id) {
            const d = document.querySelector('dialog[open]');
            wireFeat(d, d.querySelector('[name=role]'));
          }
        }),
    );
    main.querySelectorAll('[data-r]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.r);
          dlg(
            `<h2>Reset password?</h2><p>${esc(u.name)} gets a new temporary password by email (it works for 14 days) and must set their own at next sign-in. Their old password stops working and they are signed out everywhere.</p>`,
            async () => {
              const r = await api(`/users/${u.id}/reset-password`, { method: 'POST' });
              showTemp('Password reset', u, r.temp_password);
              reload();
            },
            'Reset password',
          );
        }),
    );
    main.querySelectorAll('[data-a]').forEach(
      b =>
        (b.onclick = () => {
          const u = rows.find(x => x.id === b.dataset.a),
            on = !u.is_active;
          dlg(
            `<h2>${on ? 'Activate' : 'Deactivate'} ${esc(u.name)}?</h2><p class="muted">${on ? 'They can sign in again. Add them back to services under Services.' : 'They can no longer sign in and are removed from their services. Their ticket history stays.'}</p>`,
            async () => {
              await api('/users/' + u.id, { method: 'PATCH', body: { is_active: on ? 1 : 0 } });
              toast(on ? 'Activated' : 'Deactivated');
              reload();
            },
            on ? 'Activate' : 'Deactivate',
          );
        }),
    );
  };
  const save = () => sessionStorage.setItem('uf', JSON.stringify(st)),
    reload = () => users(main, { sa });
  draw();
}

export function setOwnPassword() {
  document.body.className = 'console';
  botFor(null); // until the password is chosen nothing else of the desk is open, the help chat included
  app.innerHTML = `<div class="wrap hero" style="max-width:440px;padding-top:48px"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University">
    <h1>Set your <span>new password</span></h1><p class="muted">Hi ${esc(S.me.user.name.split(' ')[0])}, you signed in with a temporary password. Choose your own to continue.</p>
    <form id="f" class="card"><label style="margin-top:0">Temporary password <small>(from the email we sent you)</small></label><input name="current" type="password" required autofocus autocomplete="current-password">
    <label>New password <small>(8+ characters, letters and numbers)</small></label><input name="password" type="password" required autocomplete="new-password">
    <label>Confirm new password</label><input name="confirm" type="password" required autocomplete="new-password">
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn dark big">Save and continue ${I('chev', 18)}</button></p></form>
    <p style="text-align:center"><a href="#" id="lo">Sign out</a></p></div>`;
  $('#lo').onclick = e => {
    e.preventDefault();
    logout();
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const v = formVals(e.target);
    try {
      if (v.password !== v.confirm) throw new Error('The two new passwords do not match');
      const r = await api('/me/password', { method: 'POST', body: { current: v.current, password: v.password } });
      if (r.token) {
        S.token = r.token;
        localStorage.setItem('tok', r.token);
      }
      S.me = null;
      toast('Password set. Your sign-in details were emailed to you.');
      route();
    } catch (er) {
      $('#err').textContent = er.message;
    }
  };
}
