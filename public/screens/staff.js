import { campusOn, canUse } from '../shared.js';
import { I, ROLE_LABEL, S, api, avatar, cap, dlg, formVals, installBtn, tile } from '../ui/components.js';
import { $, app, esc, toast } from '../ui/base.js';
import { route } from '../router.js';
import { bellDot, campusOptions, moreSheet, sideNav, syncSubnav, tenantObj, watchSubnav } from '../ui/nav.js';
import { setOwnPassword } from './users.js';

// ================= STAFF =================
// After signing in again, staff return to the screen they were opening (a ticket from an email button), not always Home.
export function logout(expired) {
  if (expired && location.hash.startsWith('#/c')) sessionStorage.setItem('after-login', location.hash);
  // nothing of this person stays for the next one on the same device: no filters, no search text, no menu they may not see
  const keep = expired ? sessionStorage.getItem('after-login') : null;
  try {
    sessionStorage.clear();
    if (keep) sessionStorage.setItem('after-login', keep);
  } catch {
    /* storage off */
  }
  localStorage.removeItem('tok');
  localStorage.removeItem('tid');
  S.token = S.me = null;
  S.tenant = null;
  S.foodFor = S.foodOk = S.bell = undefined;
  location.hash = '#/login';
} // the next person sees only what they may
export function login() {
  if (S.token && location.hash.startsWith('#/login')) return location.replace('#/c'); // already signed in (e.g. the Sign in button in an email)
  document.body.className = 'console';
  app.innerHTML = `<div class="wrap hero" style="max-width:440px"><a class="iconbtn" href="#/" id="bk" style="margin-bottom:20px">${I('back')}</a><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University">
    <h1>Your Desk,<br><span>Organized</span> in One Place</h1><p class="muted">Sign in to see your service queue, act on tickets and track your progress.</p>
    <form id="f" class="card"><label style="margin-top:0">Email</label><input name="email" type="email" required autofocus><label>Password</label><input name="password" type="password" required>
    <div class="err" id="err"></div><p style="margin-bottom:0"><button class="btn dark big">Get started ${I('chev', 18)}</button></p>
    <p style="text-align:center;margin:14px 0 0"><button type="button" class="linkbtn" id="forgot">Forgot password?</button></p></form>${installBtn()}</div>`;
  $('#forgot').onclick = () => {
    const em = $('#f').email.value.trim();
    const d = dlg(
      `<h2>Forgot password?</h2><p class="muted">Enter your email. We'll send you a temporary password that works for 1 hour; sign in with it and choose a new one. Your current password keeps working until then.</p>
      <label for="fgem">Email</label><input id="fgem" name="email" type="email" required autocomplete="email" value="${esc(em)}">`,
      async f => {
        const r = await api('/auth/forgot', { method: 'POST', body: { email: f.email.value.trim() } });
        toast(r.message, 6000);
      },
    );
    d.querySelector('button[value=ok]').textContent = 'Email me a temporary password';
    d.querySelector('#fgem').focus();
  };
  $('#bk').onclick = e => {
    if (history.length > 1) {
      e.preventDefault();
      history.back();
    }
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await api('/auth/login', { method: 'POST', body: formVals(e.target) });
      S.token = r.token;
      localStorage.setItem('tok', r.token);
      const want = location.hash.startsWith('#/c') ? location.hash : sessionStorage.getItem('after-login') || '#/c';
      sessionStorage.removeItem('after-login');
      if (location.hash === want) route();
      else location.hash = want;
    } catch (er) {
      $('#err').textContent = er.message;
    }
  };
}
export async function shell(active, render, title) {
  document.body.className = 'console';
  if (!S.token) return login();
  if (!S.me) S.me = await api('/me');
  if (S.me.user.must_change_pw) return setOwnPassword();
  const u = S.me.user,
    sa = u.role === 'super_admin',
    admin = u.role !== 'provider';
  // a provider on teams in several campuses of the tenant picks the campus (or "All my campuses" on Home); everyone else stays on their campus
  S.work = sa ? [] : (S.me.work || [u.tenant_id]).filter(id => S.me.tenants.some(t => t.id === id));
  S.multi = u.role === 'provider' && S.work.length > 1;
  if (!sa) {
    if (!S.multi || !S.me.tenants.some(t => t.id === S.tenant)) S.tenant = u.tenant_id;
    S.campusAll = S.multi && localStorage.getItem('tall') !== '0'; // the dashboard opens on all their campuses until they pick one
    // on "All my campuses" a ticket opens on its own campus; every other screen stays on the campus last picked (else the home campus)
    if (S.campusAll && !['Ticket', 'Mail'].includes(title)) {
      const k = localStorage.getItem('tid');
      S.tenant = S.work.includes(k) ? k : u.tenant_id;
    }
  } else if (!S.tenant || !S.me.tenants.find(t => t.id === S.tenant)) S.tenant = S.me.tenants[0]?.id;
  if (S.tenant && !(S.campusAll && ['Ticket', 'Mail'].includes(title))) localStorage.setItem('tid', S.tenant);
  if (S.foodFor !== S.tenant) {
    S.foodFor = S.tenant;
    S.foodOk = S.tenant ? (await api('/food/access').catch(() => ({ ok: false }))).ok : false;
  } // food team or admin, and a food service here
  if (S.canteenFor !== S.tenant) {
    S.canteenFor = S.tenant;
    const c = S.tenant ? await api('/canteen/access').catch(() => ({})) : {};
    S.canteenOk = !!(
      c.manage ||
      c.setup ||
      c.kitchen ||
      c.counter ||
      c.owner ||
      c.inventory ||
      c.reports ||
      c.rename ||
      Object.values(c.can || {}).some(Boolean)
    );
    S.canteenOnly = S.canteenOk && c.desk === false;
  } // canteen managers, admins of a campus with the canteen on, super admins
  if (S.mailFor !== S.tenant) {
    S.mailFor = S.tenant;
    const m = S.tenant ? await api('/maildesk/me').catch(() => ({})) : {};
    S.mailOk = !!m?.role || !!(m?.off && m?.can_turn_on);
    S.mailOffHere = !!m?.off;
    S.mailOpen = m?.open || 0;
  } // mail desk: nodal officers, mail managers, admins (only when it is on)
  if (S.leadsFor !== S.tenant) {
    S.leadsFor = S.tenant;
    const c = S.tenant ? await api('/leads/access').catch(() => ({})) : {};
    S.leadsOk = !!(c.use || c.admin);
    S.leadsOn = !!c.on;
    S.leadsOnly = !!(c.use && c.caller && c.desk === false);
  } // tele-callers; admins (to set it up)
  if (S.accountsFor !== S.tenant) {
    S.accountsFor = S.tenant;
    const c = S.tenant && campusOn(tenantObj(), 'accounts') ? await api('/accounts/access').catch(() => ({})) : {};
    S.accountsOk = !!c.use;
    S.accountsOnly = !!(c.use && c.desk === false);
  } // people with an Accounts role on this campus (and the super admin), when the campus has Accounts on
  // every screen a person may open; the header shows `nav`, the phone's More sheet the ones not on the tab bar
  // a campus admin sees only the features the super admin left on for them (People → Edit → Features); providers keep their screens
  const f = k => admin && canUse(u, k),
    mine = k => !admin || canUse(u, k);
  const all = [
    ['c', 'Home', 'home'],
    ['c/new', 'New ticket', 'plus'],
    S.foodOk && ['c/food', 'Food scores', 'star'],
    S.canteenOk && campusOn(tenantObj(), 'canteen') && ['c/canteen', 'Canteen', 'utensils'],
    S.mailOk && ['c/mail', 'AI Mail', 'mail'],
    // the Executive appointments app (OAMS): admins only, when the campus has it on and the super admin left it on for them
    campusOn(tenantObj(), 'appointments') && f('appointments') && ['c/appointments', 'Appointments', 'calendar'],
    S.leadsOk && ['c/leads', 'Leads', 'phone'],
    S.accountsOk && ['c/accounts', 'Accounts', 'cash'],
    f('attention') && ['c/attention', 'Attention', 'bell'],
    mine('reports') && ['c/reports', 'Reports', 'chart'],
    mine('notices') &&
      (campusOn(tenantObj(), 'notices') || campusOn(tenantObj(), 'policies')) && [
        'c/notices',
        campusOn(tenantObj(), 'notices') ? 'Notices' : 'Policies',
        'notice',
      ],
    f('services') && ['c/services', 'Services', 'grid'],
    f('sla') && ['c/sla', 'SLA & points', 'clock'],
    f('email') && ['c/email', 'Desk emails', 'mail'],
    f('people') && ['c/users', 'People', 'users'],
    f('audit') && ['c/audit', 'Audit', 'shield'],
    sa && ['c/tenants', 'Tenants & campuses', 'building'],
  ].filter(Boolean);
  if (S.canteenOnly || S.leadsOnly || S.accountsOnly) {
    const only = [
      S.canteenOnly && ['c/canteen', 'Canteen', 'utensils'],
      S.leadsOk && S.leadsOnly && ['c/leads', 'Leads', 'phone'],
      S.accountsOnly && ['c/accounts', 'Accounts', 'cash'],
    ].filter(Boolean);
    all.splice(0, all.length, ...only);
    if (![...only.map(n => n[0]), 'c/me'].includes(active) || title === 'Ticket') return location.replace('#/' + only[0][0]);
  } // canteen staff, tele-callers and accounts staff with no ticket team: that is their desk
  // a screen typed into the address bar that this role does not have (Tenants for a campus admin, People for a provider) goes Home instead of showing a half-page
  if (!all.some(n => n[0] === active) && !['c/me', 'c/food', 'c/canteen', 'c/leads', 'c/accounts'].includes(active) && title !== 'Ticket')
    return location.replace('#/c');
  const nav = all.filter(n => n[0] !== 'c/new'); // New ticket is the Home header's primary button and the phone's centre tab
  // desktop header: the everyday screens; set-up screens (SLA, Email, People, Audit, Tenants) sit under More so the header never overflows
  const MAIN = [
      'c',
      'c/canteen',
      'c/mail',
      'c/appointments',
      ...(S.leadsOn ? ['c/leads'] : []),
      'c/accounts',
      'c/food',
      'c/attention',
      'c/reports',
      'c/services',
    ],
    navMain = nav.filter(n => MAIN.includes(n[0])),
    navMore = nav.filter(n => !MAIN.includes(n[0]));
  const cur = h => (active === h ? 'class="on" aria-current="page"' : '');
  // the bell: admins open Attention; providers their overdue tickets (they have no Attention page)
  const bellHref = f('attention') ? '#/c/attention' : '#/c',
    bellAttr = f('attention') ? '' : 'data-overdue';
  const bn = (h, l, ic, extra = '') => `<a href="#/${h}" ${cur(h)} ${extra}>${I(ic, 22)}<span>${l}</span></a>`;
  const [rail, subnav] = sideNav(all, active, title);
  app.innerHTML = `${rail}<header class="top"><div class="top-in">${subnav}
    <a class="brandlink" href="#/c" aria-label="ONE Desk home"><span class="logo-tile">${I('ticket', 18)}</span>ONE Desk</a>
    <nav aria-label="Main">${navMain.map(([h, l, ic]) => `<a href="#/${h}" ${cur(h)}>${I(ic, 17)}${l}</a>`).join('')}</nav>
    ${
      navMore.length
        ? `<div class="navmore"><button type="button" id="navmb" class="${navMore.some(n => n[0] === active) ? 'on' : ''}" aria-haspopup="menu" aria-expanded="false">${I('more', 17)}More</button>
      <div class="navmenu" id="navmm" role="menu" hidden>${navMore.map(([h, l, ic]) => `<a href="#/${h}" role="menuitem" ${cur(h)}>${tile(ic, 16)}${l}</a>`).join('')}</div></div>`
        : ''
    }
    <div class="top-r">${
      sa
        ? `<select id="tsw" aria-label="Campus">${campusOptions()}</select>`
        : S.multi
          ? `<select id="tsw" aria-label="Campus"><option value="all" ${S.campusAll ? 'selected' : ''}>All my campuses</option>${S.work
              .map(id => S.me.tenants.find(t => t.id === id))
              .map(t => `<option value="${t.id}" ${!S.campusAll && t.id === S.tenant ? 'selected' : ''}>${esc(t.code)}</option>`)
              .join('')}</select>`
          : ''
    }
      <a class="ibtn bell" href="${bellHref}" ${bellAttr} aria-label="Notifications">${I('bell', 20)}<i class="ndot" hidden></i></a>
      <a class="ibtn gear" href="#/settings" aria-label="Settings">${I('settings', 20)}</a><span class="vdiv"></span>
      <a class="melink" href="#/c/me" aria-label="Profile: ${esc(u.name)}">${avatar(u.name, 36, 'dark')}<span class="who"><b>${esc(u.name)}</b><span>${esc(ROLE_LABEL[u.role] || cap(u.role.replace('_', ' ')))}</span></span></a></div></div></header>
    <div class="cwrap">${active !== 'c' || title ? `<div class="head"><a class="iconbtn" href="#/c" id="bk" aria-label="Back">${I('back')}</a><h1>${esc(title || (all.find(n => n[0] === active) || [])[1] || '')}</h1></div>` : ''}<div id="main">Loading…</div></div>
    <nav class="bnav" aria-label="Primary" ${S.canteenOnly || S.leadsOnly || S.accountsOnly ? 'hidden' : ''}>${bn('c', 'Home', 'home')}
      <a href="${bellHref}" ${bellAttr} ${active === 'c/attention' ? 'class="on" aria-current="page"' : ''}>${I('bell', 22)}<span>Attention</span><i class="ndot" hidden></i></a>
      <a href="#/c/new" class="newt" aria-label="New ticket">${I('plus', 24)}</a>
      ${mine('reports') ? bn('c/reports', 'Reports', 'chart') : bn('c/me', 'Profile', 'user')}<button type="button" id="moreb" aria-haspopup="dialog" ${['c/services', 'c/sla', 'c/email', 'c/users', 'c/audit', 'c/tenants', 'c/food', 'c/canteen', 'c/mail', 'c/appointments', 'c/leads', 'c/accounts', 'c/notices'].includes(active) ? 'class="on"' : ''}>${I('more', 22)}<span>More</span></button></nav>`;
  app.querySelectorAll('[data-overdue]').forEach(
    a =>
      (a.onclick = () => {
        if (S.bell?.overdue === 0) sessionStorage.removeItem('qf');
        else sessionStorage.setItem('qf', JSON.stringify({ status: 'overdue' }));
        if (location.hash === '#/c') route();
      }),
  );
  if ($('#navmb')) {
    const mb = $('#navmb'),
      mm = $('#navmm'),
      shut = () => {
        mm.hidden = true;
        mb.setAttribute('aria-expanded', 'false');
      };
    mb.onclick = e => {
      e.stopPropagation();
      mm.hidden = !mm.hidden;
      mb.setAttribute('aria-expanded', String(!mm.hidden));
      if (!mm.hidden) mm.querySelector('a')?.focus();
    };
    mm.onkeydown = e => {
      if (e.key === 'Escape') {
        shut();
        mb.focus();
      }
    };
    mm.querySelectorAll('a').forEach(x => (x.onclick = shut));
    if (!S.navDoc) {
      S.navDoc = true;
      document.addEventListener('click', e => {
        const m = document.getElementById('navmm');
        if (m && !e.target.closest('.navmore')) {
          m.hidden = true;
          document.getElementById('navmb')?.setAttribute('aria-expanded', 'false');
        }
      });
    }
  }
  $('#moreb').onclick = () => moreSheet(all.filter(n => !['c', 'c/new', 'c/attention', 'c/reports'].includes(n[0])));
  bellDot(f('attention'));
  if ($('#tsw'))
    $('#tsw').onchange = e => {
      S.campusAll = e.target.value === 'all';
      S.depts = null;
      localStorage.setItem('tall', S.campusAll ? '1' : '0');
      if (S.campusAll) {
        S.bell = null;
        if (location.hash !== '#/c') location.hash = '#/c';
        else route();
        return;
      } // every campus: the Home list; other screens stay on one campus
      S.tenant = e.target.value;
      localStorage.setItem('tid', S.tenant);
      for (const k of ['qf', 'uf', 'ml', 'nf']) sessionStorage.removeItem(k); // a filter chosen on one campus (a team, a person) means nothing on another
      S.bell = null;
      route();
    };
  const main = $('#main');
  S.nav = all;
  if ($('#bk') && title === 'Ticket')
    $('#bk').onclick = e => {
      e.preventDefault();
      history.length > 1 ? history.back() : (location.hash = '#/c');
    };
  if (!S.tenant && !['c/tenants', 'c/me'].includes(active)) {
    main.innerHTML = '<p>No campus yet. <a href="#/c/tenants">Create a tenant and its first campus</a>.</p>';
    return;
  }
  document.body.classList.add('sn');
  watchSubnav(main);
  try {
    await render(main, { sa, admin, u });
  } catch (e) {
    main.innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
  syncSubnav();
}
