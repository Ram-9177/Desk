import { canUse, ADMIN_FEATURES } from './shared.js';
import { leadsPage } from './leads.js';
import { accountsPage } from './accounts.js';
import { stickyInstall, mountGuide, canInstall } from './install.js';
import { $, app, esc, mailJs, toast } from './ui/base.js';
import { I, S, api, installBtn } from './ui/components.js';
import { noticesPage } from './screens/notices-public.js';
import { portal } from './screens/public.js';
import { ticketPage, track } from './screens/food.js';
import { login, shell } from './screens/staff.js';
import { NEED_FEATURE, allView, appointmentsPage, noAccess } from './ui/nav.js';
import { pollT, queue } from './screens/queue.js';
import { workspace } from './screens/workspace.js';
import { attention, newTicket } from './screens/new-ticket.js';
import { services } from './screens/services.js';
import { users } from './screens/users.js';
import { auditPage, reports } from './screens/reports.js';
import { tenants } from './screens/tenants.js';
import { slaPage } from './screens/sla.js';
import { emailPage } from './screens/email.js';
import { mountReact, reactPage } from './react.js';
const foodPage = reactPage('food', 'Food scores'),
  canteenPage = reactPage('canteen', 'Canteen');
import { noticesAdmin, profile } from './screens/notices.js';
import { botFor } from './screens/bot.js';

// ================= ROUTER =================
// Whatever was open on top of the last page (a pop-up, a sheet, a menu) goes when the page changes: it must not sit on, or act on, another page
const closeOverlays = () => {
  document.querySelectorAll('dialog[open]').forEach(d => {
    try {
      d.close();
    } catch {
      /* already closing */
    }
    d.remove();
  });
  document.querySelectorAll('.msheet, .msheet-back, .asheet, .asheet-back').forEach(x => x.remove());
};
export async function route() {
  route.prev = route.cur;
  route.cur = location.hash; // the page before this one (used where Back must not pile up the same page twice)
  closeOverlays();
  document.onkeydown = null;
  clearInterval(pollT);
  stickyInstall();
  cornerMenu(location.hash); // Install button and the Sign in corner on every screen
  const [p, qs] = location.hash.slice(1).split('?'),
    q = new URLSearchParams(qs),
    seg = p.split('/').filter(Boolean);
  botFor(seg[0] === 'd' && seg[1] ? `/public/${seg[1]}/bot` : seg[0] === 'c' && S.token ? '/bot' : null); // the bot, for who is looking
  try {
    if (seg[0] === 'd' && seg[2] === 't') return await ticketPage(seg[1], seg[3], q);
    if (seg[0] === 'd' && seg[2] === 'track') return await track(seg[1], q);
    if (seg[0] === 'd' && seg[2] === 'canteen') return await mountReact('cafeteria', app, `#/d/${seg[1]}/canteen`, 'The canteen'); // the student canteen (React)
    if (seg[0] === 'd' && seg[2] === 'notices') return await noticesPage(seg[1], seg[3]);
    if (seg[0] === 'd') return await portal(seg[1], q, seg[2], seg[3] && decodeURIComponent(seg[3]));
    if (seg[0] === 'login') return login();
    if (seg[0] === 'install' || seg[0] === 'settings') return installPage();
    if (seg[0] === 'c') {
      const page = seg.slice(0, 2).join('/');
      const map = {
        'c/notices': noticesAdmin,
        c: queue,
        'c/new': newTicket,
        'c/attention': attention,
        'c/services': services,
        'c/users': users,
        'c/reports': reports,
        'c/sla': slaPage,
        'c/email': emailPage,
        'c/audit': auditPage,
        'c/tenants': tenants,
        'c/me': profile,
        'c/food': foodPage,
        'c/canteen': canteenPage,
        'c/leads': leadsPage,
        'c/accounts': accountsPage,
        'c/appointments': appointmentsPage,
      };
      if (page === 'c/inventory') {
        sessionStorage.setItem('canteen-go', 'inventory');
        return location.replace('#/c/canteen');
      } // the canteen's Inventory tab
      if (seg[1] === 't') {
        // a link from an email carries the ticket's campus (?c=): a super admin is switched to it, so the ticket opens
        if (q.get('c') && q.get('c') !== S.tenant) {
          if (!S.me) S.me = await api('/me').catch(() => null);
          S.tenant = q.get('c');
          if (!allView()) localStorage.setItem('tid', S.tenant);
        } // (on "All my campuses" this is not a campus picked)
        return await shell('c', (m, ctx) => workspace(m, seg[2], ctx), 'Ticket');
      }
      const need = NEED_FEATURE[page]; // a campus admin opening a screen that is turned off for them (an old link or bookmark)
      if (need && S.me?.user.role === 'tenant_admin' && !canUse(S.me.user, need))
        return await shell(page, noAccess(need), ADMIN_FEATURES.find(x => x[0] === need)[1]);
      if (seg[1] === 'mail' && seg[2] === 't') {
        // a mail opens on its mailbox's campus: ?c= (Home), else the campus code in its number (CHE-0001, alert emails)
        if (!S.me) S.me = await api('/me').catch(() => null);
        const want =
          q.get('c') ||
          S.me?.tenants.find(
            t =>
              t.code ===
              String(seg[3] || '')
                .split('-')[0]
                .toUpperCase(),
          )?.id;
        if (want && want !== S.tenant && S.me?.tenants.some(t => t.id === want)) {
          S.tenant = want;
          if (!allView()) localStorage.setItem('tid', want);
        }
      }
      if (seg[1] === 'mail') return await shell('c/mail', async m => (await mailJs()).mailPage(m, seg.slice(2), q), seg[2] === 't' ? 'Mail' : undefined);
      return await shell(page, map[page] || queue, page === 'c/me' ? 'Profile' : undefined);
    }
    document.body.className = '';
    const camps = await api('/public');
    if (camps.length === 1) return location.replace(`#/d/${camps[0].slug}`);
    if (!camps.length) {
      app.innerHTML = `<div class="wrap hero"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University"><h1>ONE <span>Desk</span></h1>
      <p class="muted">The service desk is being set up. Please check back soon.</p></div>`;
      return;
    }
    app.innerHTML = `<div class="wrap hero"><img class="logo" src="logo.png" alt="St. Mary's Rehabilitation University"><h1>ONE <span>Desk</span></h1><p class="muted">St. Mary's Group service desk. Choose your campus.</p>
      ${camps.map((c, i) => `<a class="svc" href="#/d/${c.slug}"><span class="chip c${i % 5}">${I('building', 22)}</span><span class="t"><b>${esc(c.name)}</b><span class="muted small">${esc(c.code)}</span></span><span class="chev">${I('chev')}</span></a>`).join('')}
      ${installBtn()}</div>`;
  } catch (e) {
    // no connection is not "Not found": say what happened and offer to try again
    app.innerHTML = e.offline
      ? `<div class="wrap"><h1>No connection</h1><p class="muted">${esc(e.message)}</p><p><button type="button" class="btn primary" id="retry">Try again</button></p></div>`
      : `<div class="wrap"><h1>Not found</h1><p class="muted">${esc(e.message)}</p><a href="#/">Home</a></div>`;
    if ($('#retry')) $('#retry').onclick = () => route();
  }
}
// #/install: the full "get the app" page, for a link or a QR code on a notice board
function installPage() {
  document.body.className = '';
  app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/" data-hback aria-label="Back">${I('back')}</a><h1>App &amp; settings</h1></div>
    <div class="card"><div class="idlg-h" style="padding:0 0 10px"><img src="icon-192.png" alt="" width="48" height="48"><div><b>ONE Desk</b><div class="muted small">St. Mary's service desk · free</div></div></div><div id="ig"></div></div></div>`;
  mountGuide($('#ig'), () => toast('ONE Desk installed. Find it on your home screen.'));
}
// Top-right corner on every public screen (phone and desktop): Sign in, and under it App & settings.
function cornerMenu(hash) {
  let el = document.querySelector('.corner');
  if (/^#\/(c|login)\b/.test(hash)) {
    el?.remove();
    return;
  } // the staff desk and the sign-in page have their own header
  if (!el) {
    el = document.createElement('div');
    el.className = 'corner';
    document.body.append(el);
  }
  const signed = !!S.token;
  el.innerHTML = `<button type="button" class="corner-btn" aria-haspopup="true" aria-label="Sign in and settings">${I('user', 18)}<span>${signed ? 'My desk' : 'Sign in'}</span>${I('chev', 14)}</button>
    <div class="corner-menu" role="menu">
      <a href="${signed ? '#/c' : '#/login'}" role="menuitem">${I('user', 18)}<span><b>${signed ? 'Open my desk' : 'Staff sign in'}</b><small>Service providers and admins</small></span></a>
      <a href="#/settings" role="menuitem">${I('settings', 18)}<span><b>App &amp; settings</b><small>Steps for iPhone, Android, Mac or PC</small></span></a>
      ${canInstall() ? `<a href="#" class="install" role="menuitem">${I('download', 18)}<span><b>Install app</b><small>Add ONE Desk to this device</small></span></a>` : ''}
    </div>`;
}
