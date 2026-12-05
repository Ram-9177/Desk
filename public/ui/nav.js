import { ADMIN_FEATURES, OAMS_URL } from '../shared.js';
import { canInstall } from '../install.js';
import { $, esc } from './base.js';
import { I, S, api, cardHeading, tile } from './components.js';

// ---------- Desktop navigation: an icon rail (sections) and, inside the top bar, a horizontal tab strip (the section's pages) ----------
// Phones keep the top bar and the bottom tab bar. The rail lists the same screens as the header (`all`); set-up screens
// sit under Settings. The sub sidebar shows Home's and Settings' pages, or a section's own page buttons ([data-subnav] in the
// page, e.g. the Canteen's Orders · Kitchen · Menu · Inventory): the same buttons, pressed for you, so every page works as before.
const SETTINGS_PAGES = ['c/services', 'c/sla', 'c/email', 'c/users', 'c/audit', 'c/tenants'];
const HOME_PAGES = [
  ['c', 'My tickets', 'ticket'],
  ['c/new', 'New ticket', 'plus'],
  ['c/me', 'Profile', 'user'],
];
const RAIL_LABEL = { 'c/food': 'Food', 'c/sla': 'SLA', 'c/services': 'Services' };
const SUB_ICONS = [
  [/order/i, 'list'],
  [/kitchen|kot/i, 'utensils'],
  [/counter|pos/i, 'cash'],
  [/inventor|stock/i, 'grid'],
  [/menu/i, 'book'],
  [/report|score|insight/i, 'chart'],
  [/set ?up|setting|meals/i, 'settings'],
  [/confirm/i, 'check'],
  [/hr|candidate|people|caller/i, 'users'],
  [/complain|attention/i, 'alert'],
  [/mail|deliver|email/i, 'mail'],
  [/template/i, 'file'],
  [/call|lead/i, 'phone'],
  [/brand|connection/i, 'settings'],
  [/all/i, 'list'],
  [/history|log/i, 'history'],
];
const subIcon = l => (SUB_ICONS.find(([r]) => r.test(l)) || [0, 'cdot'])[1];
export function sideNav(all, active, title) {
  const home = ['c', 'c/new', 'c/me'].includes(active) || title === 'Ticket',
    inSettings = SETTINGS_PAGES.includes(active);
  const items = all.filter(n => !['c/new', ...SETTINGS_PAGES].includes(n[0])),
    settings = all.filter(n => SETTINGS_PAGES.includes(n[0]));
  const on = h => ((h === 'c' ? home : h === '#settings' ? inSettings : active === h) ? 'class="on" aria-current="page"' : '');
  const rail = `<nav class="snrail" aria-label="Sections"><a class="snrail-logo" href="#/c" aria-label="St.Mary's ONE home"><span class="snrail-name"><small>St.Mary's</small>ONE</span></a>
    ${items.map(([h, l, ic], i) => `${i === 1 ? '<span class="snrail-div"></span>' : ''}<a href="#/${h}" ${on(h)}>${I(ic, 20)}<span>${esc(RAIL_LABEL[h] || l)}</span></a>`).join('')}
    ${settings.length ? `<a href="#/${settings[0][0]}" ${on('#settings')}>${I('settings', 20)}<span>Settings</span></a>` : ''}</nav>`;
  const tn = tenantObj(),
    sect = home
      ? ['Home', 'home', HOME_PAGES.filter(p => p[0] !== 'c/new' || all.some(n => n[0] === 'c/new'))]
      : inSettings
        ? ['Settings', 'settings', settings]
        : (n => (n ? [n[1], n[2], null] : ['', 'cdot', null]))(all.find(n => n[0] === active));
  const links = sect[2]
    ? sect[2]
        .map(
          ([h, l, ic]) =>
            `<a href="#/${h}" class="sn-i ${(h === 'c' ? active === 'c' && title !== 'Ticket' : active === h) ? 'on' : ''}">${I(ic, 18)}<span>${esc(l)}</span></a>`,
        )
        .join('')
    : '';
  return [
    rail,
    `<aside class="subnav" id="subnav" aria-label="${esc(sect[0])} pages" ${sect[2] ? '' : 'data-mirror'}><div class="sn-h">${tile(sect[1], 18)}<div><b>${esc(sect[0])}</b><small>${esc(tn?.name || '')}</small></div></div><div class="sn-list">${links}</div></aside>`,
  ];
}
// a section's own page buttons, shown in the sub sidebar (kept in step as the page redraws)
let snObs = null,
  snRaf = 0;
export function watchSubnav(main) {
  snObs?.disconnect();
  snObs = new MutationObserver(() => {
    cancelAnimationFrame(snRaf);
    snRaf = requestAnimationFrame(syncSubnav);
  });
  snObs.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
}
export function syncSubnav() {
  const sub = document.getElementById('subnav');
  if (!sub) return;
  if (!sub.hasAttribute('data-mirror')) {
    document.body.classList.remove('nosub');
    return;
  }
  const row = document.querySelector('#main [data-subnav]'),
    btns = row ? [...row.querySelectorAll(':scope > button, :scope > a')] : [];
  const sig = btns.map(b => `${b.textContent}|${b.classList.contains('on')}`).join('|');
  if (sub.dataset.sig === sig) return;
  sub.dataset.sig = sig;
  document.body.classList.toggle('nosub', !btns.length);
  sub.querySelector('.sn-list').innerHTML = btns
    .map((b, i) => {
      const cnt = b.querySelector('.cnt')?.textContent || '',
        label = b.textContent.replace(cnt, '').trim();
      return `<button type="button" class="sn-i ${b.classList.contains('on') ? 'on' : ''}" data-sub="${i}">${I(subIcon(label), 18)}<span>${esc(label)}</span>${cnt ? `<i class="sn-b">${esc(cnt)}</i>` : ''}</button>`;
    })
    .join('');
  sub.querySelectorAll('[data-sub]').forEach(
    x =>
      (x.onclick = () => {
        const r = document.querySelectorAll('#main [data-subnav] > button, #main [data-subnav] > a')[+x.dataset.sub];
        r?.click();
      }),
  );
}
// The red dot on the bell: something needs attention (admins: the Attention lists; providers: overdue tickets). Checked at most once a minute.
export const NEED_FEATURE = {
  'c/attention': 'attention',
  'c/reports': 'reports',
  'c/services': 'services',
  'c/sla': 'sla',
  'c/notices': 'notices',
  'c/users': 'people',
  'c/email': 'email',
  'c/food': 'food',
  'c/audit': 'audit',
  'c/appointments': 'appointments',
};
export const noAccess = k => main => {
  main.innerHTML = `<div class="card empty" style="text-align:center;padding:36px 20px"><div style="display:flex;justify-content:center">${tile('shield', 22)}</div><h2 style="margin:12px 0 6px">${esc(ADMIN_FEATURES.find(x => x[0] === k)[1])} is turned off for you</h2>
  <p class="muted">The super admin decides which features each campus admin can use. Ask them if you need this one.</p><a class="btn" href="#/c">Back to Home</a></div>`;
};
// Appointments: the Executive appointments app (OAMS) is a separate app with its own sign-in; this page opens it.
// Who sees the item is decided here (campus feature + the admin's feature), what they can do there by OAMS itself.
export function appointmentsPage(main) {
  const app = `${OAMS_URL}/login`,
    request = `${OAMS_URL}/request`;
  main.innerHTML = `<div class="card" style="max-width:720px">${cardHeading('calendar', 'Appointments (OAMS)')}
    <p>Requests to meet an Executive, the shared queue, the calendar and to-dos of each Executive's desk live in the <b>Appointments</b> app.</p>
    <p class="muted small">It opens in a new tab. Sign in there with your appointments account; what you can do is set on each Executive's desk (Access page).</p>
    <p style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px"><a class="btn primary" href="${esc(app)}" target="_blank" rel="noopener">${I('external', 16)} Open Appointments</a>
    <button type="button" class="btn" id="oamsCopy">${I('copy', 16)} Copy the request link</button></p>
    <p class="muted small">The request link (<a href="${esc(request)}" target="_blank" rel="noopener">${esc(request)}</a>) is the public page where anyone asks for a meeting.</p></div>`;
  $('#oamsCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(request);
      $('#oamsCopy').innerHTML = `${I('check', 16)} Copied`;
    } catch {
      prompt('Copy the request link', request);
    }
  };
}
export async function bellDot(admin) {
  const show = () => document.querySelectorAll('.ndot').forEach(d => (d.hidden = !S.bell?.on));
  show();
  if (!S.tenant || (S.bell && S.bell.for === S.tenant && Date.now() - S.bell.at < 60e3)) return;
  try {
    const rem = (await api('/reminders').catch(() => ({ due: [] }))).due.length > 0;
    const cc = admin ? null : (await api('/reports?days=7&for=home')).counts || {};
    const on = rem || (admin ? Object.values(await api('/attention')).some(l => l.length) : (cc.overdue || 0) + (cc.reopen_requests || 0) > 0);
    S.bell = { on, overdue: cc ? cc.overdue || 0 : null, at: Date.now(), for: S.tenant };
    show();
  } catch {
    /* the dot is a hint only */
  }
}
// Phone: the More sheet (the screens that are not on the tab bar, Settings, and Install app when it can be installed)
export function moreSheet(items) {
  document.querySelector('.msheet-back')?.remove();
  document.querySelector('.msheet')?.remove();
  const row = (tag, attrs, ic, label) =>
    `<${tag} class="mrow ${attrs.cls || ''}" ${attrs.a}>${tile(ic, 18)}<span class="l">${label}</span><span class="chv">${I('chev', 18)}</span></${tag}>`;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="msheet-back"></div><div class="msheet" role="dialog" aria-modal="true" aria-labelledby="mshT"><div class="grab"></div>
    <div class="msheet-h"><h2 id="mshT">More</h2><button type="button" class="msheet-x" aria-label="Close">${I('x', 20)}</button></div>
    ${items.map(([h, l, ic]) => row('a', { a: `href="#/${h}"` }, ic, l)).join('')}${row('a', { a: 'href="#/settings"' }, 'settings', 'Settings')}
    ${$('#botbtn') ? row('button', { a: 'type="button"', cls: 'bot' }, 'chat', 'Help chat') : ''}
    ${canInstall() ? row('button', { a: 'type="button"', cls: 'install' }, 'download', 'Install app') : ''}</div>`,
  );
  const sheet = document.querySelector('.msheet'),
    close = () => {
      document.querySelector('.msheet-back')?.remove();
      sheet.remove();
      document.removeEventListener('keydown', esc_);
      $('#moreb')?.focus();
    };
  const esc_ = e => {
    if (e.key === 'Escape') close();
  };
  document.querySelector('.msheet-back').onclick = close;
  sheet.querySelector('.msheet-x').onclick = close;
  document.addEventListener('keydown', esc_);
  sheet.querySelectorAll('.mrow').forEach(r => r.addEventListener('click', () => setTimeout(close, 0)));
  // phone: the help chat lives here, not as a floating button over the page
  const bot = sheet.querySelector('.mrow.bot');
  if (bot) bot.onclick = () => setTimeout(() => $('#botbtn')?.click(), 0);
  sheet.querySelector('.msheet-x').focus();
}
export const tenantObj = () => S.me.tenants.find(t => t.id === S.tenant);
// a provider on several campuses viewing "All my campuses" (known before the first screen has worked it out): a link that opens another
// campus's ticket or mail does not change the campus their other screens open on
export const allView = () => S.campusAll || (S.me?.user.role === 'provider' && (S.me.work || []).length > 1 && localStorage.getItem('tall') !== '0');
// the super admin's campus picker: campuses grouped by tenant (one tenant: a plain list)
export const campusOptions = () => {
  const opt = t => `<option value="${t.id}" ${t.id === S.tenant ? 'selected' : ''}>${esc(t.code)}</option>`,
    orgs = [...new Set(S.me.tenants.map(t => t.org_name || ''))];
  return orgs.length < 2
    ? S.me.tenants.map(opt).join('')
    : orgs
        .map(
          o =>
            `<optgroup label="${esc(o || 'No tenant')}">${S.me.tenants
              .filter(t => (t.org_name || '') === o)
              .map(opt)
              .join('')}</optgroup>`,
        )
        .join('');
};
