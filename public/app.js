// The browser app starts here. Files load in their original order (shared helpers, then the screens, then the router);
// the lines after the list start it: the click and hash watchers, the first route, the service worker.
import './shared.js';
import './canteen.js';
import './accounts.js';
import './install.js';
import './ui/base.js';
import './ui/components.js';
import './screens/notices-public.js';
import './screens/public.js';
import './screens/food.js';
import './screens/staff.js';
import './ui/nav.js';
import './screens/queue.js';
import './screens/workspace.js';
import './screens/new-ticket.js';
import './screens/services.js';
import './screens/users.js';
import './screens/reports.js';
import './screens/tenants.js';
import './screens/sla.js';
import './screens/email.js';
import './screens/notices.js';
import './screens/bot.js';
import './router.js';

import { initCanteen } from './canteen.js';
import { initReact } from './react.js';
import { app, esc, toast } from './ui/base.js';
import { I, S, api, dlg } from './ui/components.js';
import { route } from './router.js';

// a Back link that goes back to where the person came from (else to its own address)
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[data-hback]');
  if (a && history.length > 1) {
    e.preventDefault();
    history.back();
  }
});
// Escape closes a sheet or menu that is open (native pop-ups already do)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const x = document.querySelector('.asheet .msheet-x');
  if (x) {
    x.click();
    return;
  } // (the More sheet closes itself)
  const open = document.querySelector('.navmore [aria-expanded="true"], .corner [aria-expanded="true"]');
  if (open && !document.querySelector('dialog[open]')) open.click();
});
// Every visible label is tied to its field (a tap on the label lands in the field, and screen readers say its name), and
// icon-only links get a name. Done once here for every screen, whenever the page changes.
const nameFields = root => {
  root.querySelectorAll('label:not([for])').forEach(l => {
    if (l.querySelector('input, select, textarea')) return;
    let n = l.nextElementSibling;
    while (n && n.matches('small, .muted, .hint')) n = n.nextElementSibling;
    // the field right after the label, or the only field inside the box right after it. A caption above a group of choices
    // (radios, tick boxes, several fields) is not tied to any one of them: tapping it must not pick the first choice.
    const inBox = n && !n.matches('input, select, textarea') ? n.querySelectorAll('input:not([type=hidden]), select, textarea') : [];
    const f = n && (n.matches('input, select, textarea') ? n : inBox.length === 1 ? inBox[0] : null);
    if (!f || /^(radio|checkbox)$/.test(f.type || '') || f.getAttribute('aria-label') || f.labels?.length) return;
    if (!f.id) f.id = 'fld' + (nameFields.n = (nameFields.n || 0) + 1);
    l.htmlFor = f.id;
  });
  root.querySelectorAll('a.iconbtn:not([aria-label])').forEach(a => a.setAttribute('aria-label', 'Back'));
  root.querySelectorAll('dialog:not([aria-label]):not([aria-labelledby])').forEach(d => {
    const h = d.querySelector('h2, h1');
    if (h) {
      if (!h.id) h.id = 'dlgh' + (nameFields.n = (nameFields.n || 0) + 1);
      d.setAttribute('aria-labelledby', h.id);
    }
  });
};
new MutationObserver(() => {
  clearTimeout(nameFields.t);
  nameFields.t = setTimeout(() => nameFields(document.body), 60);
}).observe(document.body, { childList: true, subtree: true });
window.__toast = toast;
document.addEventListener('click', e => {
  const c = document.querySelector('.corner');
  if (!c) return;
  if (e.target.closest('.corner-btn')) c.classList.toggle('open');
  else c.classList.remove('open');
});
initCanteen({ api, esc, toast, I, dlg, app });
// the screens written in React (Accounts, Leads, …): ONE Desk's helpers, handed over once (react.js)
initReact({
  api,
  toast,
  I,
  me: () => S.me?.user?.name || '',
  role: () => S.me?.user?.role || '',
  multi: () => !!S.multi,
  reroute: () => {
    S.leadsFor = null; // the header asks again what Leads and Accounts show
    S.accountsFor = null;
    route();
  },
});
addEventListener('hashchange', route);
route();
// Installable app (PWA): the service worker caches the screens for offline opening; install.js handles the Install button and the guide.
if ('serviceWorker' in navigator && isSecureContext) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
addEventListener('appinstalled', () => {
  document.querySelectorAll('.install').forEach(b => b.closest('p')?.remove());
  toast('ONE Desk installed. Find it on your home screen.');
});
// Tab rows that do not fit (a phone): fade the edge that has more tabs past it, and bring the chosen tab into view,
// so a cut-off row reads as "scroll for more" and not as a broken label. One watcher covers every screen's tab row.
const tabEdges = t => {
  const max = t.scrollWidth - t.clientWidth;
  t.classList.toggle('tb-more', max > 2);
  t.classList.toggle('tb-s', t.scrollLeft <= 2);
  t.classList.toggle('tb-e', t.scrollLeft >= max - 2);
};
const fitTabs = () =>
  document.querySelectorAll('.tabs, .sn-list').forEach(t => {
    if (!t.dataset.fit) {
      t.dataset.fit = '1';
      t.addEventListener('scroll', () => tabEdges(t), { passive: true });
      const on = t.querySelector('.on, [aria-selected="true"]');
      if (on && t.scrollWidth > t.clientWidth) {
        const a = t.getBoundingClientRect(),
          b = on.getBoundingClientRect();
        t.scrollLeft += b.left - a.left - (a.width - b.width) / 2;
      }
    }
    tabEdges(t);
  });
let fitT;
new MutationObserver(() => {
  clearTimeout(fitT);
  fitT = setTimeout(fitTabs, 60);
}).observe(document.body, { childList: true, subtree: true });
addEventListener('resize', () => {
  clearTimeout(fitT);
  fitT = setTimeout(fitTabs, 100);
});
